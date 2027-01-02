/** Escape belongs to the page first: it closes a dialog, a menu or the quick view there. With nothing left to close, it leads back to the IDE. */
import type { WebContents } from 'electron';

/** A world of its own, so that no script of the page can reach or change what is kept here. */
const WORLD = 4711;

/** What Escape can close on a page of either server, besides leaving a field somebody writes in. */
const CLOSABLE = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"], #peek, #bulk, body.side-on';
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

// Looked at before the page reacts. Afterwards the dialog would already be gone.
const WATCH = `addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const open = [...document.querySelectorAll(${JSON.stringify(CLOSABLE)})].some((element) => element.checkVisibility());
  globalThis.keptEscape = open || document.activeElement?.matches(${JSON.stringify(FIELD)}) === true;
}, true)`;

/** So many presses within this time lead back whatever the page says. Otherwise a page that always shows a menu would hold the keyboard for good. */
const INSISTS = { presses: 3, within: 1_200 };

/** Calls back when Escape was pressed in the page and the page had no use for it. */
export function bindGuestEscape(contents: WebContents, leave: () => void): void {
  let pressed = false;
  let kept: number[] = [];
  contents.on('dom-ready', () => { void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: WATCH }]).catch(() => undefined); });
  contents.on('before-input-event', (_event, input) => {
    if (input.key !== 'Escape') return;
    if (input.type === 'keyDown') { pressed = true; return; }
    if (input.type !== 'keyUp' || !pressed) return;
    pressed = false;
    // The key goes up long after the page has seen it go down, so the answer is there.
    contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: 'globalThis.keptEscape === true' }])
      .then(answer => {
        const now = Date.now();
        kept = answer === true ? [...kept.filter(at => now - at < INSISTS.within), now] : [];
        if (answer === true && kept.length < INSISTS.presses) return;
        kept = [];
        leave();
      }, leave);
  });
}
