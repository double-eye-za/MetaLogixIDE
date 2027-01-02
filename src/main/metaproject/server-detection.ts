/** Asks an origin which Metaproject server answers there. The answer is never kept: it can change while metaIDE runs. */
import { z } from 'zod';
import { parseMetaprojectOrigin, type MetaprojectOrigin } from '@shared/metaproject-contract';
import { requireWebBody, WebFailure, type WebReply, type WebRequest } from './web-session';

export type ServerKind = 'classic' | 'next';

export const announcementPath = '/api/agents/mcp.json';
const announcement = z.object({ mcpServers: z.object({ metaproject: z.object({ type: z.literal('http'), url: z.string().max(2048) }) }) });

/** Only a clear answer decides. A failing network or an overloaded server says nothing about its kind. */
export async function detectServer(origin: MetaprojectOrigin, request: WebRequest, signal: AbortSignal): Promise<ServerKind | { readonly movedTo: MetaprojectOrigin }> {
  const reply = await request({ path: announcementPath, signal });
  if (reply.status === 408) throw new WebFailure('network');
  if (reply.status === 429 || reply.status >= 500) requireWebBody(reply, origin, false);
  const movedTo = 'location' in reply && [307, 308].includes(reply.status) ? samePageElsewhere(reply.location, origin) : null;
  if (movedTo) return { movedTo };
  const announced = announcedAddress(reply);
  if (announced === null) return 'classic';
  if (announced !== `${origin}/mcp`) throw new WebFailure('protocol');
  return 'next';
}

/** Only the very same page on another HTTPS origin counts as a move. That origin still has to answer for itself. */
function samePageElsewhere(location: string, origin: MetaprojectOrigin): MetaprojectOrigin | null {
  const url = URL.parse(location);
  const target = url && parseMetaprojectOrigin(url.origin, false);
  return target && target !== origin && url.href === `${target}${announcementPath}` ? target : null;
}

function announcedAddress(reply: WebReply): string | null {
  if (!('body' in reply) || reply.status !== 200 || !/^application\/json(?:;|$)/i.test(reply.contentType)) return null;
  try { return announcement.parse(JSON.parse(reply.body.toString('utf8'))).mcpServers.metaproject.url; }
  catch { return null; }
}
