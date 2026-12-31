/** Projects on the new server. It has no chat, so nothing connects here and nothing retries. */
import { z } from 'zod';
import type { MetaprojectCompany, MetaprojectOrigin, MetaprojectRemoteProject, RemoteProjectRef } from '@shared/metaproject-contract';
import { nextBoard } from './board-rules';
import type { CreateRemote } from './client';
import { nextProject, projectsPath, readOverview, type NextProject, type Overview } from './next-overview';
import type { ProjectClient } from './server';
import { webJson, WebFailure, type WebReply, type WebRequest } from './web-session';

interface NextClientOptions {
  readonly origin: MetaprojectOrigin;
  readonly request: WebRequest;
  readonly signal: AbortSignal;
  rejected(): void;
}

const created = z.object({ project: nextProject });
const refusal = z.object({ refusal: z.string().max(64) });

export class NextClient implements ProjectClient {
  readonly board = nextBoard;

  constructor(private readonly options: NextClientOptions) {}

  start(): void { /* There is no live connection to open. */ }

  async listProjects(): Promise<MetaprojectRemoteProject[]> {
    const { projects, companies } = await this.overview();
    return projects.map(project => remoteProject(project, companies));
  }

  async companies(): Promise<MetaprojectCompany[]> {
    return creatable(await this.overview());
  }

  /** Links from before the move keep their number. The project it became knows that number. */
  async checkProject(remote: RemoteProjectRef): Promise<string> {
    const { projects } = await this.overview();
    const matches = projects.filter(project => typeof remote === 'number' ? project.former.includes(remote) : project.id === remote);
    const [project] = matches;
    // Two projects with one number would make this a guess, and a wrong board is worse than none.
    if (!project || matches.length > 1) throw new WebFailure('not-found');
    if (!this.board.isBoard(project.address)) throw new WebFailure('protocol');
    return project.address;
  }

  /** Create one project; never retry automatically. */
  async createProject({ name, description, projectType, company }: CreateRemote): Promise<MetaprojectRemoteProject> {
    // The new server has neither. Losing what somebody wrote would be worse than refusing it.
    if (description || projectType) throw new WebFailure('invalid-input');
    const { origin, request, signal } = this.options;
    return this.live(async () => {
      const overview = await readOverview(origin, request, signal);
      const target = company ?? onlyCompany(overview);
      const reply = await request({ path: projectsPath, method: 'POST', json: { company: target, name }, sameOrigin: true, signal });
      if (reply.status === 400) throw new WebFailure('invalid-input');
      if (reply.status === 409) throw new WebFailure('denied', undefined, refusalOf(reply) === 'paused' ? 'paused' : 'not-created');
      return remoteProject(webJson(reply, origin, created).project, overview.companies);
    });
  }

  private overview(): Promise<Overview> {
    const { origin, request, signal } = this.options;
    return this.live(() => readOverview(origin, request, signal));
  }

  private async live<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof WebFailure && error.reason === 'expired') this.options.rejected();
      throw error;
    }
  }
}

function creatable({ companies }: Overview): MetaprojectCompany[] {
  return companies.filter(company => company.create).map(({ id, name }) => ({ id, name }));
}

function onlyCompany(overview: Overview): string {
  const [first, ...others] = creatable(overview);
  if (!first) throw new WebFailure('denied');
  if (others.length) throw new WebFailure('invalid-input');
  return first.id;
}

/** Name the company only where there is more than one to mix up. */
function remoteProject({ id, name, key, company }: NextProject, companies: Overview['companies']): MetaprojectRemoteProject {
  const owner = companies.length > 1 ? companies.find(candidate => candidate.id === company)?.name : undefined;
  return { uid: id, name, identifier: key, ...(owner ? { company: owner } : {}) };
}

function refusalOf(reply: WebReply): string | undefined {
  if (!('body' in reply)) return undefined;
  try { return refusal.parse(JSON.parse(reply.body.toString('utf8'))).refusal; }
  catch { return undefined; }
}
