/** The word the new server gives for a no, when it gives one. */
import { z } from 'zod';
import type { WebReply } from './web-session';

const refusal = z.object({ refusal: z.string().max(64) });

export function refusalOf(reply: WebReply): string | undefined {
  if (!('body' in reply)) return undefined;
  try { return refusal.parse(JSON.parse(reply.body.toString('utf8'))).refusal; }
  catch { return undefined; }
}
