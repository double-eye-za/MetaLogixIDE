// @vitest-environment jsdom
/** App's project-tab persistence: on cold start, reopens the last-selected project id from localStorage. */
import { App } from '@renderer/App';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/types';

const project = (id: number): Project => ({
  id, rootId: 1, path: `/work/${id}`, name: `Project ${id}`, metaprojectProjectId: null,
  linkedChatChannelId: null, lastOpenedAt: null, pinned: false, hidden: false,
  firstLaunchedAt: null, config: {},
});

const bridge = vi.hoisted(() => ({
  calls: [] as Array<{ channel: string; payload: unknown }>,
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  openResolver: null as ((payload: { project: Project }) => void) | null,
  projectsExist: new Set<number>([1, 7, 9]),
}));

vi.mock('@renderer/api', () => ({
  api: {
    on: (channel: string, listener: (payload: unknown) => void) => {
      const listeners = bridge.listeners.get(channel) ?? new Set<(payload: unknown) => void>();
      listeners.add(listener);
      bridge.listeners.set(channel, listeners);
      return () => { listeners.delete(listener); };
    },
    invoke: async (channel: string, payload: { id?: number; key?: string } | undefined) => {
      bridge.calls.push({ channel, payload });
      if (channel === 'metaproject:session-status') return { phase: 'signed-out', epoch: 0 };
      if (channel === 'metaproject:assignment-get') return { ok: false };
      if (channel === 'metaproject:board-open') return new Promise(() => {});
      if (channel === 'metaproject:board-layout' || channel === 'metaproject:board-close') return { ok: true };
      if (channel === 'projects:open') {
        const id = payload?.id ?? 0;
        if (!bridge.projectsExist.has(id)) throw new Error('unknown project');
        return { project: project(id) };
      }
      if (channel === 'projects:list') return { projects: [...bridge.projectsExist].map((id) => project(id)) };
      if (channel === 'shells:alive-list') return { shells: [] };
      if (channel === 'settings:get') return { value: undefined };
      return {};
    },
  },
}));
vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  useReducedMotion: () => true,
  m: { div: ({ children, className }: { children: ReactNode; className?: string }) => <div className={className}>{children}</div> },
}));
vi.mock('@renderer/fonts/use-apply-ui-font', () => ({ useApplyUiFont: () => undefined }));
vi.mock('@renderer/hooks/useTheme', () => ({ useTheme: () => ({
  mode: 'dark', effective: 'dark', cycle: () => undefined, setMode: () => undefined, setPalette: () => undefined,
}) }));
vi.mock('@renderer/hooks/useClaudePermissionMode', () => ({ useClaudePermissionMode: () => ({ status: 'chosen', mode: 'default' }) }));
vi.mock('@renderer/hooks/useAgentStates', () => ({
  useProjectAgentState: () => 'idle',
  useShellAgentState: () => ({ state: 'idle' }),
  useAgentStateMap: () => new Map(),
}));
vi.mock('@renderer/hooks/useWindowTerminalFocus', () => ({
  useWindowTerminalFocus: () => undefined,
  terminalFocus: { requestProjectFocus: () => undefined, cancelRequest: () => undefined, requestFocus: () => undefined },
}));
vi.mock('@renderer/hooks/useTerminalGeometryHold', () => ({ useTerminalGeometryHold: () => undefined }));
vi.mock('@renderer/hooks/usePrefersReducedMotion', () => ({ usePrefersReducedMotion: () => false }));
vi.mock('@renderer/hooks/useRoots', () => ({ useRoots: () => ({ roots: [], refresh: async () => undefined }) }));
vi.mock('@renderer/hooks/useGitStatus', () => ({ useGitStatus: () => ({
  status: { isRepo: false, dirty: false, files: {}, branch: null, ahead: 0, behind: 0 },
  refresh: async () => undefined,
}) }));
vi.mock('@renderer/hooks/useTaskCount', () => ({ useTaskCount: () => 0 }));
vi.mock('@renderer/hooks/useKeepAwake', () => ({ useKeepAwake: () => null }));
vi.mock('@renderer/hooks/useEnvDrafts', () => ({ useEnvDrafts: () => ({ isDirty: () => false }) }));
vi.mock('@renderer/hooks/usePoppedShells', () => ({ usePoppedShells: () => ({ isPopped: () => false }) }));
vi.mock('@renderer/hooks/useReportViewedShells', () => ({ useReportViewedShells: () => undefined }));
vi.mock('@renderer/hooks/useFrostedGlassAttributes', () => ({ useFrostedGlassAttributes: () => undefined }));
vi.mock('@renderer/hooks/useExternalDragGuard', () => ({ useExternalDragGuard: () => undefined }));
vi.mock('@renderer/components/FoldPane', () => ({ FoldPane: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@renderer/components/Sidebar', () => ({
  Sidebar: ({ onSelect, selectedProjectId }: { onSelect: (project: Project) => void; selectedProjectId: number | null }) =>
    <aside data-testid="sidebar" data-selected={String(selectedProjectId ?? '')}>
      <button onClick={() => onSelect(project(7))}>Select 7</button>
    </aside>,
}));
vi.mock('@renderer/components/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('@renderer/components/CommandPalette', () => ({ CommandPalette: () => null }));
vi.mock('@renderer/components/ShellTab', () => ({ ShellTab: () => null }));
vi.mock('@renderer/components/FilesTab', () => ({ FilesTab: () => null }));
vi.mock('@renderer/components/ActivityTab', () => ({ ActivityTab: () => null }));
vi.mock('@renderer/components/ChatTab', () => ({ ChatTab: () => null }));
vi.mock('@renderer/components/Settings', () => ({ Settings: () => null }));
vi.mock('@renderer/components/NewProjectDialog', () => ({ NewProjectDialog: () => null }));
vi.mock('@renderer/components/ProjectSettingsTab', () => ({ ProjectSettingsTab: ({ children }: { children: ReactNode }) =>
  <section data-testid="project-settings-view">{children}</section> }));
vi.mock('@renderer/components/ProjectEnvTab', () => ({ ProjectEnvTab: () => null }));
vi.mock('@renderer/components/ShellTabsBar', () => ({ ShellTabsBar: () => null }));
vi.mock('@renderer/components/ShellSplit', () => ({ ShellSplit: () => null }));

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const flush = async (): Promise<void> => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };

async function mountApp(): Promise<void> {
  container = document.createElement('div');
  document.body.append(container);
  const mountedRoot = createRoot(container);
  root = mountedRoot;
  await act(async () => { mountedRoot.render(<App />); });
  await flush();
  await flush();
}

beforeEach(() => {
  bridge.calls = [];
  bridge.listeners = new Map();
  bridge.projectsExist = new Set([1, 7, 9]);
  localStorage.clear();
});
afterEach(() => {
  if (root) { act(() => { root!.unmount(); }); root = null; }
  if (container) { container.remove(); container = null; }
});

describe('App last-project persistence', () => {
  it('reopens the last project on cold start when its id is in localStorage', async () => {
    localStorage.setItem('metaide.lastProjectId', '7');
    await mountApp();
    const opens = bridge.calls.filter((c) => c.channel === 'projects:open');
    expect(opens.some((c) => (c.payload as { id: number }).id === 7)).toBe(true);
    expect(document.querySelector('[data-testid="sidebar"]')?.getAttribute('data-selected')).toBe('7');
  });

  it('does not open a project on cold start when the key is absent', async () => {
    await mountApp();
    const opens = bridge.calls.filter((c) => c.channel === 'projects:open');
    expect(opens).toHaveLength(0);
    expect(document.querySelector('[data-testid="sidebar"]')?.getAttribute('data-selected')).toBe('');
  });

  it('falls back to no selection when the persisted project no longer exists', async () => {
    localStorage.setItem('metaide.lastProjectId', '999');
    bridge.projectsExist = new Set([1, 7, 9]);
    await mountApp();
    expect(document.querySelector('[data-testid="sidebar"]')?.getAttribute('data-selected')).toBe('');
  });

  it('writes the newly selected project id to localStorage when the user picks one', async () => {
    await mountApp();
    await act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent === 'Select 7')!.click(); });
    await flush();
    await flush();
    expect(localStorage.getItem('metaide.lastProjectId')).toBe('7');
  });
});
