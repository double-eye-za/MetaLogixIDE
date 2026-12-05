import { describe, it, expect, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PaletteCards } from '@renderer/components/settings/PaletteCards';
import type { ThemePalette } from '@renderer/hooks/useTheme';
import { ACCENT_TABLE, FAMILY_SWATCHES } from '@renderer/theme/accent-table';
import { DEFAULT_ACCENT, THEME_FAMILY_IDS, type ThemeFamily } from '@renderer/theme/theme-contract';

type Props = Record<string, unknown> & { children?: ReactNode };

interface Card {
  attrs: string;
  inner: string;
}

const FAMILY_NAMES = ['metaIDE', 'Catppuccin', 'Rosé Pine', 'Nord', 'Tokyo Night'];

function expectedSwatches(family: ThemeFamily, mode: 'dark' | 'light'): string[] {
  const [base, green, highlight] = FAMILY_SWATCHES[family][mode];
  const accent = ACCENT_TABLE[family] as Record<string, Record<'dark' | 'light', { accent: string }>>;
  return [base, accent[DEFAULT_ACCENT[family][mode]]![mode].accent, green, highlight];
}

const PALETTES: ThemePalette[] = [...THEME_FAMILY_IDS];

function render(palette: ThemePalette, effective: 'light' | 'dark'): string {
  return renderToStaticMarkup(<PaletteCards palette={palette} effective={effective} onSelect={() => {}} />);
}

function cards(html: string): Card[] {
  const found = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((m) => ({ attrs: m[1] ?? '', inner: m[2] ?? '' }));
  expect(found).toHaveLength(5);
  return found;
}

function accessibleName(inner: string): string {
  return inner.replace(/<svg.*?<\/svg>/g, '').replace(/<span aria-hidden="true".*?<\/span><\/span>/g, '').replace(/<[^>]+>/g, '').trim();
}

function swatches(inner: string): string[] {
  return [...inner.matchAll(/style="background:\s*([^;"]+);?"/g)].map((m) => m[1] ?? '');
}

function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...elements(node.props.children)];
}

describe('PaletteCards', () => {
  it('renders five buttons in order named metaIDE, Catppuccin, Rosé Pine, Nord and Tokyo Night', () => {
    const cs = cards(render('default', 'dark'));
    expect(cs.map((c) => accessibleName(c.inner))).toEqual(FAMILY_NAMES);
    for (const c of cs) expect(c.attrs).toContain('type="button"');
  });

  it.each(PALETTES)('with %s selected only that card is pressed and carries the check icon', (palette) => {
    const cs = cards(render(palette, 'dark'));
    const index = PALETTES.indexOf(palette);
    expect(cs.map((c) => /aria-pressed="([^"]*)"/.exec(c.attrs)?.[1])).toEqual(PALETTES.map((_, i) => String(i === index)));
    expect(cs.map((c) => c.inner.includes('<svg'))).toEqual(PALETTES.map((_, i) => i === index));
    expect(cs[index]?.inner).toMatch(/<svg[^>]*aria-hidden="true"[^>]*width="14"[^>]*height="14"/);
  });

  it('gives only the selected card the accent-soft fill and inset accent ring', () => {
    const cs = cards(render('catppuccin', 'light'));
    expect(cs.map((c) => c.attrs.includes('bg-[--accent-soft]'))).toEqual([false, true, false, false, false]);
    expect(cs.map((c) => c.attrs.includes('shadow-[inset_0_0_0_1.5px_var(--accent)]'))).toEqual([false, true, false, false, false]);
  });

  it.each(['dark', 'light'] as const)('each card previews its own %s swatch set whichever palette is selected', (effective) => {
    for (const palette of PALETTES) {
      const cs = cards(render(palette, effective));
      for (const c of cs) {
        expect(swatches(c.inner)).toEqual(expectedSwatches(PALETTES[FAMILY_NAMES.indexOf(accessibleName(c.inner))]!, effective));
      }
    }
  });

  it('shows the family default accent in the card: Rosé Pine light previews Pine, dark previews Iris', () => {
    const light = cards(render('default', 'light'))[2]!;
    expect(swatches(light.inner)[1]).toBe('#286983');
    expect(swatches(cards(render('default', 'dark'))[2]!.inner)[1]).toBe(ACCENT_TABLE['rose-pine'].iris.dark.accent);
  });

  it('gives each card its family test id', () => {
    expect(cards(render('default', 'dark')).map((c) => /data-testid="([^"]*)"/.exec(c.attrs)?.[1])).toEqual(
      PALETTES.map((p) => `theme-card-${p}`),
    );
  });

  it('keeps the swatch bar hidden from assistive technology', () => {
    for (const c of cards(render('default', 'dark'))) {
      expect(c.inner).toMatch(/^<span aria-hidden="true"[^>]*>(<span[^>]*style="background:[^"]*"[^>]*><\/span>){4}<\/span>/);
    }
  });

  it('uses no literal colour in card chrome classes', () => {
    for (const c of cards(render('rose-pine', 'dark'))) {
      const classes = [...`${c.attrs}${c.inner}`.matchAll(/class="([^"]*)"/g)].map((m) => m[1]).join(' ');
      expect(classes).not.toMatch(/#|rgb|hsl/i);
    }
  });

  it('clicking a card selects its palette', () => {
    const onSelect = vi.fn();
    const buttons = elements(PaletteCards({ palette: 'default', effective: 'dark', onSelect })).filter((e) => e.type === 'button');
    expect(buttons).toHaveLength(5);
    buttons.forEach((b) => (b.props.onClick as () => void)());
    expect(onSelect.mock.calls).toEqual(PALETTES.map((p) => [p]));
  });
});
