// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@renderer/api', () => ({ api: { invoke: bridge.invoke, on: () => () => undefined } }));
const { FeedbackDialog } = await import('@renderer/components/FeedbackDialog');

const markdown = '# [bug] The chip wraps\n\nIt wraps in a narrow window.';
const boardUrl = 'https://board.fixture.invalid/projects/129/kanban';
const copied = 'Report text copied to your clipboard. Open the board and paste it into a new ticket.';
const writeText = vi.fn<(text: string) => Promise<void>>();
let root: Root;
let node: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  writeText.mockReset().mockResolvedValue(undefined);
  bridge.invoke.mockReset().mockImplementation(async (channel: string) => {
    if (channel === 'feedback:submit') return { ok: true, markdown, boardUrl, message: copied };
    throw new Error('no browser');
  });
  node = document.createElement('div'); document.body.append(node); root = createRoot(node);
});
afterEach(() => { act(() => root.unmount()); node.remove(); vi.unstubAllGlobals(); });

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function compose(): Promise<void> {
  await act(async () => root.render(<FeedbackDialog open onClose={() => undefined} />));
  const title = find('feedback-title') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'The chip wraps');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => find('feedback-submit')?.click());
}

it('says the text is on the clipboard once it is there', async () => {
  await compose();
  expect(writeText).toHaveBeenCalledWith(markdown);
  expect(find('feedback-confirmation')?.textContent).toBe(copied);
  expect(find('feedback-text')).toBeNull();
});

it('shows the text to copy by hand when the clipboard does not take it', async () => {
  writeText.mockRejectedValue(new Error('denied'));
  await compose();
  expect(find('feedback-confirmation')?.textContent).not.toContain('copied');
  expect((find('feedback-text') as HTMLTextAreaElement).value).toBe(markdown);
});

it('says where the board is when the browser does not open', async () => {
  await compose();
  await act(async () => find('feedback-open-board')?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain(boardUrl);
});
