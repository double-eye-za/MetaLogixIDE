import { describe, expect, it, vi } from 'vitest';
import { bridgeMetaprojectMessageToAgentBus } from '@main/metaproject/chat-bridge';
import type { ChatService } from '@main/chat/service';

function fakeChat(): { service: ChatService; appends: Array<Parameters<ChatService['append']>[0]> } {
  const appends: Array<Parameters<ChatService['append']>[0]> = [];
  const service: ChatService = {
    append: vi.fn(async req => {
      appends.push(req);
      return { entry: { id: 'id', ts: 't', from: { device: 'd', ...req.from }, to: req.to ?? [], body: req.body } };
    }),
    ingest: vi.fn(async (_pid, entry) => ({ entry, appended: true })),
    list: vi.fn(async () => ({ entries: [] })),
    listSince: vi.fn(async () => ({ entries: [] })),
  };
  return { service, appends };
}

describe('bridgeMetaprojectMessageToAgentBus', () => {
  it('does not bridge when the message has no mentions', async () => {
    const { service, appends } = fakeChat();
    const res = await bridgeMetaprojectMessageToAgentBus({ chat: service }, { projectId: 7, body: 'morning!' });
    expect(res.outcome).toBe('no-agent-mentions');
    expect(appends).toHaveLength(0);
  });

  it('does not bridge when the only mentions are @human and @all', async () => {
    const { service, appends } = fakeChat();
    const res = await bridgeMetaprojectMessageToAgentBus(
      { chat: service },
      { projectId: 7, body: 'hi @human and @all, status?' },
    );
    expect(res.outcome).toBe('no-agent-mentions');
    expect(appends).toHaveLength(0);
  });

  it('bridges a single @agent mention to the local chat bus', async () => {
    const { service, appends } = fakeChat();
    const res = await bridgeMetaprojectMessageToAgentBus(
      { chat: service },
      { projectId: 7, body: '@claude please rerun the auth tests' },
    );
    expect(res.outcome).toBe('bridged');
    expect(res.mentions).toEqual([{ agent: 'claude' }]);
    expect(appends).toHaveLength(1);
    expect(appends[0]).toMatchObject({
      projectId: 7,
      from: { agent: 'human', shell: 0, label: 'metaproject' },
      to: [{ agent: 'claude' }],
      body: '@claude please rerun the auth tests',
    });
  });

  it('bridges multiple distinct agent mentions in one append', async () => {
    const { service, appends } = fakeChat();
    const res = await bridgeMetaprojectMessageToAgentBus(
      { chat: service },
      { projectId: 7, body: '@claude#1 and @codex@laptop please sync' },
    );
    expect(res.outcome).toBe('bridged');
    expect(res.mentions).toEqual([
      { agent: 'claude', shell: 1 },
      { agent: 'codex', device: 'laptop' },
    ]);
    expect(appends).toHaveLength(1);
    const [first] = appends;
    expect(first?.to).toEqual([
      { agent: 'claude', shell: 1 },
      { agent: 'codex', device: 'laptop' },
    ]);
  });

  it('carries channel label and replyIn through to the bridged entry', async () => {
    const { service, appends } = fakeChat();
    await bridgeMetaprojectMessageToAgentBus(
      { chat: service },
      { projectId: 7, body: '@claude look at this', channelLabel: 'auth', replyIn: 'abc-1' },
    );
    const [first] = appends;
    expect(first?.from.label).toBe('metaproject#auth');
    expect(first?.reply_in).toBe('abc-1');
  });

  it('reports no-project when the chat service rejects the projectId', async () => {
    const service: ChatService = {
      append: vi.fn(async () => { throw new Error('unknown project 99'); }),
      ingest: vi.fn(),
      list: vi.fn(),
      listSince: vi.fn(),
    } as unknown as ChatService;
    const res = await bridgeMetaprojectMessageToAgentBus({ chat: service }, { projectId: 99, body: '@claude hi' });
    expect(res.outcome).toBe('no-project');
    expect(res.mentions).toEqual([{ agent: 'claude' }]);
  });
});
