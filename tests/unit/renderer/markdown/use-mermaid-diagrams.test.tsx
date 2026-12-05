// @vitest-environment jsdom
/**
 * useMermaidDiagrams re-renders its diagrams when the document's palette or accent changes (spec
 * settings-tabs-themes AC14, AC22, D10): the Mermaid palette reads `--accent`, so `data-accent` on `<html>`
 * is a re-render signal alongside `data-palette`; any other root attribute is not.
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MERMAID_BLOCK_CLASS, MERMAID_SOURCE_CLASS, type DiagramRenderer } from '@renderer/markdown/contract';

vi.mock('@renderer/markdown/mermaid/mermaidRenderer', () => ({ mermaidRenderer: { render: vi.fn() } }));

import { useMermaidDiagrams } from '@renderer/markdown/mermaid/useMermaidDiagrams';

const HTML = `<div class="${MERMAID_BLOCK_CLASS}"><pre class="${MERMAID_SOURCE_CLASS}">graph TD; A-->B</pre></div>`;

function Preview({ renderer }: { renderer: DiagramRenderer }) {
  const ref = useRef<HTMLDivElement>(null);
  useMermaidDiagrams(ref, HTML, 'dark', renderer);
  return <div ref={ref} dangerouslySetInnerHTML={{ __html: HTML }} />;
}

const root = document.documentElement;

beforeEach(() => {
  for (const a of ['data-palette', 'data-accent', 'data-theme', 'data-other']) root.removeAttribute(a);
});

afterEach(() => cleanup());

async function mounted() {
  const renderer = { render: vi.fn(async () => ({ ok: true as const, svg: '<svg></svg>' })) };
  render(<Preview renderer={renderer} />);
  await waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(1));
  return renderer;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

describe('useMermaidDiagrams document signals', () => {
  it('re-renders on an accent change (AC22)', async () => {
    const renderer = await mounted();
    act(() => root.setAttribute('data-accent', 'aurora-orange'));
    await waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(2));
  });

  it('re-renders on a family change (AC14)', async () => {
    const renderer = await mounted();
    act(() => root.setAttribute('data-palette', 'nord'));
    await waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(2));
  });

  it('does not re-render for an unrelated root attribute or an inline style change', async () => {
    const renderer = await mounted();
    act(() => {
      root.setAttribute('data-other', 'x');
      root.style.setProperty('--accent', '#123456');
    });
    await settle();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    root.style.removeProperty('--accent');
  });
});
