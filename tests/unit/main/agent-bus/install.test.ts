/**
 * Composition root of the agent bus: the METAIDE_AGENT_BUS_FAIL hook and start-up failures return null after
 * logging (so the decorator injects nothing and the outbox watchers keep running), the registry follows PTY
 * spawn/exit generations, a real request on the real loopback server reaches the chat/intent services with the
 * token's identity, the connect watcher is fed by the agent-status tracker, and stop tears everything down.
 */
import { EventEmitter } from 'node:events';
import { request as httpRequest } from 'node:http';
import log from 'electron-log/main';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentShellStateEntry } from '@shared/agent-state';

vi.mock('electron', () => ({ app: { getVersion: () => '4.5.6' } }));

const { installAgentBus } = await import('@main/agent-bus/install');
const { busPaths } = await import('@main/agent-bus/contract');
type Services = import('@main/services').Services;
type Handle = import('@main/agent-bus/contract').AgentBusHandle;

const HOME = '/home/tester';
const SHELL = { projectId: 7, shellIndex: 1 };

function fakeServices() {
  const ptyManager = new EventEmitter();
  const trackerListeners: Array<(e: AgentShellStateEntry) => void> = [];
  const unsubscribe = vi.fn();
  const services = {
    homeDir: HOME,
    ptyManager,
    agentStatus: {
      onChange: vi.fn((l: (e: AgentShellStateEntry) => void) => {
        trackerListeners.push(l);
        return unsubscribe;
      }),
    },
    chat: {
      append: vi.fn(async () => ({ entry: { id: 'e1' } })),
      list: vi.fn(async () => ({ entries: [] })),
    },
    intent: { set: vi.fn(() => 'set'), addProject: vi.fn() },
    projects: {
      get: vi.fn((id: number) =>
        id === 7 ? { id: 7, path: '/projects/seven', name: 'seven' } : null,
      ),
    },
    feedbackLimiter: { check: vi.fn(() => ({ ok: true, retryAfterMs: 0 })), record: vi.fn() },
    settings: { get: vi.fn(() => true) },
    shells: {
      list: vi.fn(() => [{ projectId: 7, shellIndex: 1, launchArgv: ['/bin/zsh', '-l'] }]),
    },
    chatOutbox: { stop: vi.fn() },
  };
  return { services, asServices: services as unknown as Services, trackerListeners, unsubscribe };
}

function fileOps() {
  return {
    writeFiles: vi.fn(async () => undefined),
    readFile: vi.fn(() => null),
    removeFile: vi.fn(),
  };
}

let handle: Handle | null = null;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errorSpy = vi.spyOn(log, 'error').mockImplementation(() => undefined);
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  vi.spyOn(log, 'info').mockImplementation(() => undefined);
});

afterEach(async () => {
  await handle?.stop();
  handle = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function post(
  url: string,
  token: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  json: { result?: { content: Array<{ text: string }>; isError?: boolean } };
}> {
  const u = new URL(url);
  const raw = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const sse = (res.headers['content-type'] ?? '').startsWith('text/event-stream');
          const text = sse
            ? (
                raw
                  .split('\n')
                  .filter((l) => l.startsWith('data:'))
                  .at(-1) ?? ''
              ).slice(5)
            : raw;
          resolve({ status: res.statusCode ?? 0, json: text.trim() ? JSON.parse(text) : {} });
        });
      },
    );
    req.on('error', reject);
    req.end(raw);
  });
}

const META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'mock', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

const toolCall = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name, arguments: args, _meta: META },
});
const MODERN = { 'mcp-protocol-version': '2026-07-28' };

describe('failure paths return null after logging', () => {
  it('METAIDE_AGENT_BUS_FAIL=1 starts nothing', async () => {
    const f = fakeServices();
    const ops = fileOps();
    const startServer = vi.fn();
    expect(
      await installAgentBus(f.asServices, {
        ...ops,
        env: { METAIDE_AGENT_BUS_FAIL: '1' },
        startServer,
      }),
    ).toBeNull();
    expect(startServer).not.toHaveBeenCalled();
    expect(ops.writeFiles).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[agent-bus]'),
      expect.anything(),
    );
    expect(f.services.ptyManager.listenerCount('spawn')).toBe(0);
  });

  it('a file-writing failure is logged and the outbox watchers are left running', async () => {
    const f = fakeServices();
    const ops = {
      ...fileOps(),
      writeFiles: vi.fn(async () => {
        throw new Error('EACCES');
      }),
    };
    const startServer = vi.fn();
    expect(await installAgentBus(f.asServices, { ...ops, env: {}, startServer })).toBeNull();
    expect(startServer).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
    expect(f.services.chatOutbox.stop).not.toHaveBeenCalled();
  });

  it('a server start failure is logged and nothing is wired', async () => {
    const f = fakeServices();
    const startServer = vi.fn(async () => {
      throw new Error('EADDRNOTAVAIL');
    });
    expect(await installAgentBus(f.asServices, { ...fileOps(), env: {}, startServer })).toBeNull();
    expect(errorSpy).toHaveBeenCalled();
    expect(f.services.ptyManager.listenerCount('spawn')).toBe(0);
    expect(f.services.agentStatus.onChange).not.toHaveBeenCalled();
  });
});

describe('running service', () => {
  it('writes the bus files under busPaths(homeDir)', async () => {
    const f = fakeServices();
    const ops = fileOps();
    handle = await installAgentBus(f.asServices, { ...ops, env: {} });
    expect(ops.writeFiles).toHaveBeenCalledWith(
      busPaths(HOME),
      expect.objectContaining({ platform: process.platform }),
    );
    expect(handle!.paths).toEqual(busPaths(HOME));
    expect(handle!.baseUrl()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  });

  it('a token works only once its spawn is bound, and stops at exit', async () => {
    const f = fakeServices();
    const ops = fileOps();
    handle = await installAgentBus(f.asServices, { ...ops, env: {} });
    const { token } = handle!.issue(SHELL);
    const url = `${handle!.baseUrl()}/codex`;
    expect(
      (
        await post(
          url,
          token,
          toolCall('send_chat', { to: [{ agent: 'human' }], body: 'hi' }),
          MODERN,
        )
      ).status,
    ).toBe(401);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'gen-1', agent: null });
    const ok = await post(
      url,
      token,
      toolCall('send_chat', { to: [{ agent: 'human' }], body: 'hi' }),
      MODERN,
    );
    expect(ok.status).toBe(200);
    expect(ok.json.result?.content[0]?.text).toBe('sent (id e1)');
    expect(f.services.chat.append).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 7, from: { agent: 'codex', shell: 1 }, body: 'hi' }),
    );
    const skip = handle!.skipFilePath(SHELL);
    f.services.ptyManager.emit('exit', { ...SHELL, generation: 'gen-1', code: 0 });
    expect(ops.removeFile).toHaveBeenCalledWith(skip);
    expect((await post(url, token, toolCall('read_chat', {}), MODERN)).status).toBe(401);
  });

  it('wires set_status and report_issue to services.intent and the shared feedback limiter', async () => {
    const f = fakeServices();
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: 'claude' });
    const url = `${handle!.baseUrl()}/claude`;
    await post(url, token, toolCall('set_status', { text: 'testing' }), MODERN);
    expect(f.services.intent.set).toHaveBeenCalledWith(7, {
      agent: 'claude',
      shell: 1,
      text: 'testing',
    });
    const reported = await post(
      url,
      token,
      toolCall('report_issue', { type: 'bug', title: 'x' }),
      MODERN,
    );
    expect(reported.json.result?.content[0]?.text).toBe('reported');
    expect(f.services.feedbackLimiter.record).toHaveBeenCalledWith({
      kind: 'agent',
      agent: 'claude',
    });
  });

  it('serves the instructions and the app version on initialize (legacy era)', async () => {
    const f = fakeServices();
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: 'codex' });
    const reply = await post(`${handle!.baseUrl()}/codex`, token, {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'codex', version: '0.172.0' },
      },
    });
    expect(reply.status).toBe(200);
    expect(reply.json.result).toMatchObject({
      instructions: expect.stringContaining('send_chat'),
      serverInfo: { name: 'metaide', version: '4.5.6' },
    });
  });

  it('feeds the agent-status tracker into the connect watcher', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = fakeServices();
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: null });
    for (const l of f.trackerListeners) l({ ...SHELL, agent: 'claude', state: 'idle' });
    vi.advanceTimersByTime(30_000);
    expect(log.warn).toHaveBeenCalledWith(
      '[agent-bus] claude in shell 1 has not connected to metaIDE tools: agent older than 2.1.332 or user config overrides',
      { projectId: 7 },
    );
  });

  it('works without an agent-status tracker', async () => {
    const f = fakeServices();
    (f.services as { agentStatus: unknown }).agentStatus = null;
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    expect(handle).not.toBeNull();
  });

  it('stop closes the server, unwires the PTY and tracker listeners, and reports no base URL', async () => {
    const f = fakeServices();
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const url = handle!.baseUrl()!;
    await handle!.stop();
    const stopped = handle!;
    handle = null;
    expect(stopped.baseUrl()).toBeNull();
    expect(f.services.ptyManager.listenerCount('spawn')).toBe(0);
    expect(f.services.ptyManager.listenerCount('exit')).toBe(0);
    expect(f.services.ptyManager.listenerCount('status-exit')).toBe(0);
    expect(f.unsubscribe).toHaveBeenCalled();
    await expect(post(`${url}/claude`, 'x', {})).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('fix round', () => {
  it('B1: set_status works for a project opened after the intent watcher started', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { startIntentWatcher } = await import('@main/chat/intent-watcher');
    const dir = mkdtempSync(join(tmpdir(), 'bus-late-project-'));
    const changed: unknown[] = [];
    const intent = startIntentWatcher({ projects: [], onChanged: (p) => changed.push(p) });
    const f = fakeServices();
    Object.assign(f.services, {
      intent,
      projects: { get: (id: number) => (id === 7 ? { id: 7, path: dir, name: 'late' } : null) },
    });
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: 'claude' });
    const url = `${handle!.baseUrl()}/claude`;
    const first = await post(url, token, toolCall('set_status', { text: 'late project' }), MODERN);
    expect(first.json.result?.content[0]?.text).toBe('status set');
    const again = await post(url, token, toolCall('set_status', { text: 'second' }), MODERN);
    expect(again.json.result?.content[0]?.text).toBe('status set');
    expect(changed).toHaveLength(2);
    expect(intent.list(7).map((u) => u.text)).toEqual(['second']);
    intent.stop();
  });

  it('B1: a project metaIDE does not know is still refused', async () => {
    const f = fakeServices();
    f.services.intent.set.mockReturnValue('unknown-project');
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const shell = { projectId: 99, shellIndex: 0 };
    const { token } = handle!.issue(shell);
    f.services.ptyManager.emit('spawn', { ...shell, pid: 1, generation: 'g', agent: 'claude' });
    const reply = await post(
      `${handle!.baseUrl()}/claude`,
      token,
      toolCall('set_status', { text: 'x' }),
      MODERN,
    );
    expect(reply.json.result?.isError).toBe(true);
    expect(f.services.intent.addProject).not.toHaveBeenCalled();
  });

  it('O1: the token stops working as soon as the shell is asked to stop (status-exit), before the PTY exits', async () => {
    const f = fakeServices();
    const ops = fileOps();
    handle = await installAgentBus(f.asServices, { ...ops, env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'gen-1', agent: null });
    const url = `${handle!.baseUrl()}/codex`;
    expect((await post(url, token, toolCall('read_chat', {}), MODERN)).status).toBe(200);
    const skip = handle!.skipFilePath(SHELL);
    f.services.ptyManager.emit('status-exit', {
      ...SHELL,
      pid: 1,
      generation: 'gen-1',
      agent: null,
    });
    expect((await post(url, token, toolCall('read_chat', {}), MODERN)).status).toBe(401);
    expect(ops.removeFile).toHaveBeenCalledWith(skip);
    f.services.ptyManager.emit('exit', { ...SHELL, generation: 'gen-1', code: 0 });
    expect(ops.removeFile).toHaveBeenCalledTimes(1);
  });

  it('B2: subscriptions/listen answers with headers at once over real HTTP', async () => {
    const f = fakeServices();
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: 'claude' });
    const u = new URL(`${handle!.baseUrl()}/claude`);
    const started = Date.now();
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: u.hostname,
          port: u.port,
          path: u.pathname,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${token}`,
            ...MODERN,
          },
        },
        (res) => {
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on('error', (err) => (req.destroyed ? undefined : reject(err)));
      req.setTimeout(1500, () => reject(new Error('no response headers within 1.5 s')));
      req.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'subscriptions/listen',
          params: { notifications: { toolsListChanged: true }, _meta: META },
        }),
      );
    });
    expect(status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('production defaults (gate M1)', () => {
  it('the default skip-file reader gives the version hint when the skip file is missing and the skip reason when it is present, and the default remover deletes it on exit', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, existsSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { dirname, join } = await import('node:path');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const f = fakeServices();
    f.services.homeDir = mkdtempSync(join(tmpdir(), 'bus-skip-reader-'));
    handle = await installAgentBus(f.asServices, {
      writeFiles: vi.fn(async () => undefined),
      env: {},
    });
    const other = { projectId: 7, shellIndex: 2 };
    handle!.issue(SHELL);
    handle!.issue(other);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g1', agent: null });
    f.services.ptyManager.emit('spawn', { ...other, pid: 2, generation: 'g2', agent: null });
    const skip = handle!.skipFilePath(SHELL)!;
    mkdirSync(dirname(skip), { recursive: true });
    writeFileSync(skip, 'claude\talias\n');
    for (const l of f.trackerListeners) {
      l({ ...SHELL, agent: 'claude', state: 'idle' });
      l({ ...other, agent: 'claude', state: 'idle' });
    }
    vi.advanceTimersByTime(30_000);
    expect(log.warn).toHaveBeenCalledWith(
      '[agent-bus] claude in shell 1 has not connected to metaIDE tools: user alias for claude',
      { projectId: 7 },
    );
    expect(log.warn).toHaveBeenCalledWith(
      '[agent-bus] claude in shell 2 has not connected to metaIDE tools: agent older than 2.1.332 or user config overrides',
      { projectId: 7 },
    );
    f.services.ptyManager.emit('exit', { ...SHELL, generation: 'g1', code: 0 });
    expect(existsSync(skip)).toBe(false);
    rmSync(f.services.homeDir, { recursive: true, force: true });
  });

  it('set_status is refused when metaIDE has no intent watcher', async () => {
    const f = fakeServices();
    (f.services as { intent: unknown }).intent = undefined;
    handle = await installAgentBus(f.asServices, { ...fileOps(), env: {} });
    const { token } = handle!.issue(SHELL);
    f.services.ptyManager.emit('spawn', { ...SHELL, pid: 1, generation: 'g', agent: 'claude' });
    const reply = await post(
      `${handle!.baseUrl()}/claude`,
      token,
      toolCall('set_status', { text: 'x' }),
      MODERN,
    );
    expect(reply.json.result?.content[0]?.text).toBe('refused: status is unavailable');
  });

  it('stop twice resolves and closes the server once', async () => {
    const { startBusHttpServer } = await import('@main/agent-bus/http-server');
    const f = fakeServices();
    const close = vi.fn<() => Promise<void>>();
    const startServer: typeof startBusHttpServer = async (deps) => {
      const real = await startBusHttpServer(deps);
      close.mockImplementation(real.close);
      return { ...real, close };
    };
    const started = (await installAgentBus(f.asServices, { ...fileOps(), env: {}, startServer }))!;
    await expect(started.stop()).resolves.toBeUndefined();
    await expect(started.stop()).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledTimes(1);
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
