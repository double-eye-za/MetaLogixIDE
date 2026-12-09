import { describe, it, expect, vi } from 'vitest';
import { MissedNotices, type MissedNoticeDraft } from '@main/notifications/missed-notices';
import { AwayDetector } from '@main/notifications/away-detector';
import { TaskbarSignals, type SignalWindow } from '@main/notifications/taskbar-signals';

const draft = (projectId: number, shellIndex: number, over: Partial<MissedNoticeDraft> = {}): MissedNoticeDraft => ({
  projectId, shellIndex, projectName: `p${projectId}`, place: `p${projectId}`, tabLabel: 'Claude',
  kind: 'needs-input', headline: 'Claude needs permission', body: 'Wants to run: npm test', ...over,
});

describe('MissedNotices', () => {
  it('stamps entries with the injected clock and lists newest first', () => {
    let t = 1000;
    const store = new MissedNotices(() => t);
    store.record(draft(1, 0));
    t = 2000;
    store.record(draft(2, 0));
    expect(store.list().map((n) => [n.projectId, n.at])).toEqual([[2, 2000], [1, 1000]]);
  });

  it('keeps one entry per shell: the latest replaces the older one', () => {
    let t = 1;
    const store = new MissedNotices(() => t++);
    store.record(draft(1, 0, { kind: 'needs-input' }));
    store.record(draft(1, 0, { kind: 'finished', headline: 'Claude finished' }));
    expect(store.count()).toBe(1);
    expect(store.list()[0]).toMatchObject({ kind: 'finished', headline: 'Claude finished' });
  });

  it('dismiss removes one shell and reports whether it existed', () => {
    const store = new MissedNotices(() => 0);
    store.record(draft(1, 0));
    store.record(draft(1, 1));
    expect(store.dismiss({ projectId: 1, shellIndex: 0 })).toBe(true);
    expect(store.dismiss({ projectId: 1, shellIndex: 0 })).toBe(false);
    expect(store.list().map((n) => n.shellIndex)).toEqual([1]);
  });

  it('dismissWhere removes matching shells and only notifies when something went', () => {
    const store = new MissedNotices(() => 0);
    const seen = vi.fn();
    store.record(draft(1, 0));
    store.record(draft(2, 0));
    store.onChange(seen);
    expect(store.dismissWhere(() => false)).toBe(false);
    expect(seen).not.toHaveBeenCalled();
    expect(store.dismissWhere((s) => s.projectId === 2)).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(store.list().map((n) => n.projectId)).toEqual([1]);
  });

  it('clearAll empties the inbox and is silent when already empty', () => {
    const store = new MissedNotices(() => 0);
    const seen = vi.fn();
    store.onChange(seen);
    store.clearAll();
    expect(seen).not.toHaveBeenCalled();
    store.record(draft(1, 0));
    store.clearAll();
    expect(store.count()).toBe(0);
    expect(seen).toHaveBeenLastCalledWith({ notices: [], added: false });
  });

  it('tells listeners whether a change was an addition, and survives a throwing listener', () => {
    const store = new MissedNotices(() => 0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen = vi.fn();
    store.onChange(() => { throw new Error('boom'); });
    const off = store.onChange(seen);
    store.record(draft(1, 0));
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ added: true }));
    store.dismiss({ projectId: 1, shellIndex: 0 });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ added: false }));
    off();
    store.record(draft(1, 0));
    expect(seen).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe('AwayDetector', () => {
  const FIVE_MIN = 5 * 60_000;

  it('fires once when input resumes after an idle stretch at or past the threshold', () => {
    const d = new AwayDetector();
    expect(d.sample(10_000, FIVE_MIN)).toBe(false);
    expect(d.sample(FIVE_MIN, FIVE_MIN)).toBe(false);
    expect(d.sample(FIVE_MIN + 5000, FIVE_MIN)).toBe(false);
    expect(d.sample(1000, FIVE_MIN)).toBe(true);
    expect(d.sample(6000, FIVE_MIN)).toBe(false);
  });

  it('does not fire for a short break', () => {
    const d = new AwayDetector();
    d.sample(60_000, FIVE_MIN);
    expect(d.sample(500, FIVE_MIN)).toBe(false);
  });

  it('ignores nonsense samples', () => {
    const d = new AwayDetector();
    d.sample(FIVE_MIN * 2, FIVE_MIN);
    expect(d.sample(Number.NaN, FIVE_MIN)).toBe(false);
    expect(d.sample(-1, FIVE_MIN)).toBe(false);
    expect(d.sample(0, FIVE_MIN)).toBe(true);
  });
});

describe('TaskbarSignals', () => {
  function setup(opts: { platform?: NodeJS.Platform; focused?: boolean; minimized?: boolean; enabled?: boolean } = {}) {
    const win: SignalWindow & { calls: string[] } = {
      calls: [],
      isDestroyed: () => false,
      isFocused: () => opts.focused ?? false,
      isMinimized: () => opts.minimized ?? false,
      flashFrame(f) { this.calls.push(`flash:${f}`); },
      setOverlayIcon(img, desc) { this.calls.push(`overlay:${img === null ? 'null' : 'img'}:${desc}`); },
    };
    const deps = {
      platform: opts.platform ?? 'win32',
      mainWindow: () => win,
      enabled: () => opts.enabled ?? true,
      setDockBadge: vi.fn(),
      setBadgeCount: vi.fn(),
    };
    return { signals: new TaskbarSignals(deps), win, deps };
  }

  it('flashes when a notice is added while the window is unfocused, not when focused', () => {
    const a = setup({ focused: false });
    a.signals.update(1, true);
    expect(a.win.calls).toContain('flash:true');
    const b = setup({ focused: true });
    b.signals.update(1, true);
    expect(b.win.calls).not.toContain('flash:true');
    const c = setup({ focused: true, minimized: true });
    c.signals.update(1, true);
    expect(c.win.calls).toContain('flash:true');
  });

  it('stops flashing on focus and when the inbox empties', () => {
    const { signals, win } = setup();
    signals.update(1, true);
    signals.focused();
    expect(win.calls.at(-1)).toBe('flash:false');
    signals.update(0, false);
    expect(win.calls).toContain('overlay:null:');
  });

  it('sets the dock badge text on macOS and the badge count on Linux', () => {
    const mac = setup({ platform: 'darwin' });
    mac.signals.update(3, true);
    expect(mac.deps.setDockBadge).toHaveBeenLastCalledWith('3');
    mac.signals.update(0, false);
    expect(mac.deps.setDockBadge).toHaveBeenLastCalledWith('');
    const linux = setup({ platform: 'linux' });
    linux.signals.update(2, true);
    expect(linux.deps.setBadgeCount).toHaveBeenLastCalledWith(2);
  });

  it('applies the renderer-drawn Windows overlay only for the current count', () => {
    const { signals, win } = setup();
    signals.update(2, true);
    signals.setOverlay(1, 'stale');
    expect(win.calls.filter((c) => c.startsWith('overlay'))).toEqual([]);
    signals.setOverlay(2, 'img');
    expect(win.calls.at(-1)).toBe('overlay:img:2 missed notices');
  });

  it('does nothing visible when the setting is off', () => {
    const { signals, win, deps } = setup({ platform: 'darwin', enabled: false });
    signals.update(2, true);
    expect(win.calls).not.toContain('flash:true');
    expect(deps.setDockBadge).toHaveBeenLastCalledWith('');
  });
});
