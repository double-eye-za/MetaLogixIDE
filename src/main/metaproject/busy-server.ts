/** Waits out the short pause the new server asks for while a company has too much to do at once. */
import type { WebReply, WebRequest } from './web-session';

/** Nobody looks at a spinner for longer. Past that it is better to say that the server is out of reach. */
const LONGEST_PAUSE_MS = 5_000;

/**
 * Ask once more after that pause. The server says it before it does anything, but a proxy may answer
 * the same way. So this is only for questions, and for writes that do no harm when they arrive twice.
 */
export function patient(request: WebRequest): WebRequest {
  return async input => {
    const reply = await request(input);
    const pause = pauseOf(reply);
    if (pause === null) return reply;
    await wait(pause, input.signal);
    return request(input);
  };
}

function pauseOf(reply: WebReply): number | null {
  if (reply.status !== 503 || !('retryAfter' in reply) || !/^\d{1,3}$/.test(reply.retryAfter ?? '')) return null;
  const pause = Number(reply.retryAfter) * 1000;
  return pause <= LONGEST_PAUSE_MS ? pause : null;
}

/** Ends early when the session does. The request that follows then reports that. */
function wait(pause: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, pause);
    signal.addEventListener('abort', done, { once: true });
  });
}
