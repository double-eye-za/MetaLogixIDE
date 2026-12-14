/**
 * Signals that outlast a pop-up: the taskbar button flashes when an unseen notice arrives while the
 * window is unfocused, and the app icon carries the count of unseen notices. Electron is injected.
 *
 * The count badge differs per OS: macOS and Linux take a number directly; Windows needs an overlay
 * image, which the renderer draws because the main process has no canvas.
 */

/** The window operations used here. */
export interface SignalWindow {
  isDestroyed(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  flashFrame(flash: boolean): void;
  setOverlayIcon(image: unknown, description: string): void;
}

/** Collaborators. */
export interface TaskbarSignalDeps {
  platform: NodeJS.Platform;
  mainWindow(): SignalWindow | null;
  /** Whether the user wants the flash and count. */
  enabled(): boolean;
  /** macOS dock badge text; '' clears it. */
  setDockBadge(text: string): void;
  /** Linux launcher badge count. */
  setBadgeCount(count: number): void;
}

/** Drives the taskbar flash and count badge from the inbox size. */
export class TaskbarSignals {
  private count = 0;

  constructor(private readonly deps: TaskbarSignalDeps) {}

  /** The inbox changed to `count` entries; `added` is true when a new notice arrived. */
  update(count: number, added: boolean): void {
    this.count = count;
    const win = this.live();
    if (!this.deps.enabled()) { win?.flashFrame(false); this.applyCount(0, win); return; }
    // A minimized window can still report focus on Windows, but nobody is looking at it.
    if (added && win && (win.isMinimized() || !win.isFocused())) win.flashFrame(true);
    if (count === 0) win?.flashFrame(false);
    this.applyCount(count, win);
  }

  /** The main window gained focus: stop flashing (the count stays until the notices are cleared). */
  focused(): void {
    this.live()?.flashFrame(false);
  }

  /** The number currently tracked. */
  current(): number {
    return this.count;
  }

  /** Windows overlay drawn by the renderer; ignored if the count moved on or the signal is off. */
  setOverlay(count: number, image: unknown): void {
    const win = this.live();
    if (this.deps.platform !== 'win32' || !win || !this.deps.enabled() || count !== this.count || count === 0) return;
    win.setOverlayIcon(image, `${count} missed notice${count === 1 ? '' : 's'}`);
  }

  private live(): SignalWindow | null {
    const win = this.deps.mainWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  private applyCount(count: number, win: SignalWindow | null): void {
    switch (this.deps.platform) {
      case 'darwin': this.deps.setDockBadge(count === 0 ? '' : String(count)); break;
      case 'linux': this.deps.setBadgeCount(count); break;
      case 'win32': if (count === 0) win?.setOverlayIcon(null, ''); break;
      default: break;
    }
  }
}
