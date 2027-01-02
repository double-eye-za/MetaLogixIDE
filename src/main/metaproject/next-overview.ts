/** What the new server tells one person about themselves, their companies and their projects. */
import { z } from 'zod';
import { accountUid, remoteProjectUid, type MetaprojectOrigin } from '@shared/metaproject-contract';
import { projectListCap, webJson, type WebRequest } from './web-session';

const text = z.string().min(1).max(1024);
export const nextProject = z.object({
  id: remoteProjectUid, key: text, name: text, company: text,
  address: z.string().max(1024),
  /** The numbers this project had on the earlier server. Links written there still name them. */
  former: z.array(z.number().int().positive()),
});
const overview = z.object({
  person: z.object({ id: accountUid, name: z.string().max(1024), mail: z.string().min(1).max(254) }),
  companies: z.array(z.object({ id: text, name: text, create: z.boolean() })),
  projects: z.array(nextProject),
});
export type NextProject = z.output<typeof nextProject>;
export type Overview = z.output<typeof overview>;
export const projectsPath = '/api/projects';

export async function readOverview(origin: MetaprojectOrigin, request: WebRequest, signal: AbortSignal): Promise<Overview> {
  return webJson(await request({ path: projectsPath, signal, limit: projectListCap }), origin, overview);
}
