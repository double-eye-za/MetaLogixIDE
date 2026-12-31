import { EventEmitter } from 'node:events';
import type { Session } from 'electron';
import { expect, it, vi } from 'vitest';
import { chromiumRequest } from '@main/metaproject/web-session';
import { parseMetaprojectOrigin } from '@shared/metaproject-contract';

const chromium = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('electron', () => ({ net: { request: chromium.request }, session: {} }));

it('names the origin on a write without a token and reads how long the server wants to rest', async () => {
  const origin = parseMetaprojectOrigin('https://example.test', false);
  if (!origin) throw new Error('invalid fixture origin');
  const bus = new EventEmitter();
  const port = { on: bus.on.bind(bus), abort: vi.fn(), setHeader: vi.fn(), end: vi.fn() };
  chromium.request.mockReturnValue(port);
  const pending = chromiumRequest({} as Session, origin)({ path: '/api/auth/sign-out', method: 'POST', json: {}, sameOrigin: true, signal: new AbortController().signal });
  expect(port.setHeader.mock.calls).toEqual([['Accept', 'application/json'], ['Content-Type', 'application/json'], ['Origin', origin]]);
  expect(port.end).toHaveBeenCalledWith('{}');
  const response = Object.assign(new EventEmitter(), { statusCode: 429, headers: { 'content-type': 'application/json', 'x-retry-after': '40' } });
  bus.emit('response', response);
  response.emit('end');
  await expect(pending).resolves.toMatchObject({ status: 429, retryAfter: '40' });
});
