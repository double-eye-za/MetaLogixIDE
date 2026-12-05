// @vitest-environment jsdom
/**
 * Theme stays per machine (spec settings-tabs-themes AC27): a remote-source ShellTab, viewing a shell on
 * another machine, builds its xterm theme from the viewer's own `<html>` tokens. Nothing from the host
 * reaches the theme: the bridge handle carries bytes only, so a viewer on Nord sees Nord colours whatever
 * family the host runs.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const terminals = vi.hoisted(() => ({ instances: [] as { ctorOpts: Record<string, unknown>; options: Record<string, unknown> }[] }));

vi.mock('@renderer/api', () => ({ api: { invoke: vi.fn(async () => ({ output: '', alive: false, replayPosition: 0, profiles: [] })), on: () => () => {} } }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    unicode = { activeVersion: '' }; cols = 80; rows = 24; options: Record<string, unknown>; ctorOpts: Record<string, unknown>;
    buffer = { active: { getLine: () => undefined }, onBufferChange: () => ({ dispose() {} }) };
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    constructor(opts: Record<string, unknown>) { this.ctorOpts = opts; this.options = { ...opts }; terminals.instances.push(this); }
    loadAddon() {} open() {} write() {} reset() {} dispose() {} focus() {} paste() {} refresh() {}
    attachCustomKeyEventHandler() {} registerLinkProvider = vi.fn(() => ({ dispose() {} }));
    onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; } onSelectionChange() { return { dispose() {} }; }
    onRender() { return { dispose() {} }; }
    hasSelection() { return false; } getSelection() { return ''; } element = document.createElement('div');
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 }; } dispose() {} } }));
vi.mock('@xterm/addon-unicode11', () => ({ Unicode11Addon: class { dispose() {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { dispose() {} } }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext() {} findPrevious() {} clearDecorations() {} dispose() {} } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
vi.mock('@renderer/terminal-font-update', () => ({
  createTerminalFontUpdater: () => ({ apply: async () => {}, dispose() {} }),
  createTerminalGeometrySynchronizer: () => Object.assign(() => {}, {}),
}));
vi.mock('@renderer/fonts/font-settings-context', () => ({ useFontSettings: () => ({ terminalFontFamily: null }) }));
vi.mock('@renderer/fonts/terminal-font-size-context', () => ({ useTerminalFontSize: () => ({ size: 13, ready: true, setSize: () => {} }) }));
vi.mock('@renderer/fonts/terminal-font-weight-context', () => ({ useTerminalFontWeight: () => ({ weight: 400, boldWeight: 700, ready: true }) }));
vi.mock('@renderer/shortcut-platform', () => ({ useShortcutPlatform: () => 'mac' }));
vi.mock('@renderer/hooks/useTerminalDrop', () => ({ useTerminalDrop: () => ({ overlay: null, handlers: {} }) }));
vi.mock('@renderer/hooks/useTerminalPaste', () => ({ useTerminalPaste: () => () => {} }));
vi.mock('@renderer/hooks/useWindowTerminalFocus', () => ({ terminalFocus: { register: () => ({ unregister() {} }) } }));
vi.mock('@renderer/terminal-geometry-hold', () => ({ isTerminalGeometryHeld: () => false, onTerminalGeometryRelease: () => () => {} }));
vi.mock('@renderer/p2p/remoteShellBridge', () => ({
  openRemoteShell: () => ({ onData() {}, onClose() {}, onInputError() {}, onExit() {}, send() {}, resize() {}, close() {} }),
}));

import { ShellTab } from '@renderer/components/ShellTab';

/** The viewer's Nord dark terminal tokens (themes/nord.css, the official Nord terminal port). */
const VIEWER_NORD = {
  '--term-fg': '#d8dee9',
  '--term-cursor': '#d8dee9',
  '--term-selection': '#434c5e',
  '--term-black': '#3b4252',
  '--term-red': '#bf616a',
  '--term-green': '#a3be8c',
  '--term-yellow': '#ebcb8b',
  '--term-blue': '#81a1c1',
  '--term-magenta': '#b48ead',
  '--term-cyan': '#88c0d0',
  '--term-white': '#e5e9f0',
  '--term-bright-black': '#4c566a',
  '--term-bright-cyan': '#8fbcbb',
  '--term-bright-white': '#eceff4',
} as const;

const root = document.documentElement;

beforeEach(() => {
  terminals.instances.length = 0;
  root.setAttribute('data-palette', 'nord');
  for (const [name, value] of Object.entries(VIEWER_NORD)) root.style.setProperty(name, value);
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  root.removeAttribute('style');
  root.removeAttribute('data-palette');
  vi.unstubAllGlobals();
});

describe('remote terminal theme (AC27)', () => {
  it("builds a remote ShellTab's xterm theme from the viewer's document tokens", () => {
    render(<ShellTab projectId={3} shellIndex={1} source={{ kind: 'remote', deviceId: 'tower' }} />);
    const theme = terminals.instances[0]?.ctorOpts.theme as Record<string, string>;
    expect(theme).toMatchObject({
      foreground: '#d8dee9',
      cursor: '#d8dee9',
      selectionBackground: '#434c5e',
      black: '#3b4252',
      red: '#bf616a',
      green: '#a3be8c',
      yellow: '#ebcb8b',
      blue: '#81a1c1',
      magenta: '#b48ead',
      cyan: '#88c0d0',
      white: '#e5e9f0',
      brightBlack: '#4c566a',
      brightCyan: '#8fbcbb',
      brightWhite: '#eceff4',
    });
  });

  it('builds the same theme for a remote and a local ShellTab on the same viewer', () => {
    render(<ShellTab projectId={3} shellIndex={1} source={{ kind: 'remote', deviceId: 'tower' }} />);
    render(<ShellTab projectId={3} shellIndex={2} />);
    const [remote, local] = terminals.instances;
    expect(remote?.ctorOpts.theme).toEqual(local?.ctorOpts.theme);
  });
});
