/** Projects on the new server. It has no chat, so nothing connects here and nothing retries. */
import { z } from 'zod';
import type { MetaprojectCompany, MetaprojectOrigin, MetaprojectRemoteProject, RemoteProjectRef, RemoteProjectUid } from '@shared/metaproject-contract';
import { nextBoard } from './board-rules';
import { patient } from './busy-server';
import type { CreateRemote } from './client';
import { nextProject, projectsPath, readOverview, type NextProject, type Overview } from './next-overview';
import { refusalOf } from './next-refusal';
import { NextTickets, type TicketClient } from './next-tickets';
import type { ProjectClient } from './server';
import { webJson, WebFailure, type WebRequest } from './web-session';

interface NextClientOptions {
  readonly origin: MetaprojectOrigin;
  readonly request: WebRequest;
  readonly signal: AbortSignal;
  rejected(): void;
}

const created = z.object({ project: nextProject });

export class NextClient implements ProjectClient {
  readonly board = nextBoard;
  readonly chat = false;
  readonly tickets: TicketClient;
  private readonly uids = new Map<number, RemoteProjectUid>();
  /** For everything but creating a project, which must never happen twice. */
  private readonly patient: WebRequest;

  constructor(private readonly options: NextClientOptions) {
    const { origin, signal } = options;
    this.patient = patient(options.request);
    this.tickets = new NextTickets({ origin, request: this.patient, signal, live: work => this.live(work), uid: remote => this.uid(remote) });
  }

  start(): void { /* There is no live connection to open. */ }

  async listProjects(): Promise<MetaprojectRemoteProject[]> {
    const { projects, companies } = await this.overview();
    return projects.map(project => remoteProject(project, companies));
  }

  async companies(): Promise<MetaprojectCompany[]> {
    return creatable(await this.overview());
  }

  async checkProject(remote: RemoteProjectRef): Promise<string> {
    const { address } = await this.linked(remote);
    if (!this.board.isBoard(address)) throw new WebFailure('protocol');
    return address;
  }

  /** Links from before the move keep their number. The project it became knows that number. */
  private async linked(remote: RemoteProjectRef): Promise<NextProject> {
    const { projects } = await this.overview();
    const matches = projects.filter(project => typeof remote === 'number' ? project.former.includes(remote) : project.id === remote);
    const [project] = matches;
    // Two projects with one number would make this a guess, and a wrong board is worse than none.
    if (!project || matches.length > 1) throw new WebFailure('not-found');
    return project;
  }

  /** A former number stays with its project, so it is looked up once per sign-in. */
  private async uid(remote: RemoteProjectRef): Promise<RemoteProjectUid> {
    if (typeof remote !== 'number') return remote;
    const uid = this.uids.get(remote) ?? (await this.linked(remote)).id;
    this.uids.set(remote, uid);
    return uid;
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
    const { origin, signal } = this.options;
    return this.live(() => readOverview(origin, this.patient, signal));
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
