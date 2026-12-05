// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AccentPicker } from '@renderer/components/settings/AccentPicker';
import { ACCENT_TABLE } from '@renderer/theme/accent-table';
import { ACCENT_IDS, ACCENT_LABELS, THEME_FAMILY_IDS } from '@renderer/theme/theme-contract';

afterEach(cleanup);

function setup(family: (typeof THEME_FAMILY_IDS)[number], accent: string, effective: 'dark' | 'light' = 'dark') {
  const onSelect = vi.fn();
  render(<AccentPicker family={family} accent={accent as never} effective={effective} onSelect={onSelect} />);
  return { onSelect, group: screen.getByRole('radiogroup', { name: 'Accent' }) };
}

describe('AccentPicker', () => {
  it.each(THEME_FAMILY_IDS)('%s: one named radio per accent, in picker order, 6 to 8', (family) => {
    const { group } = setup(family, ACCENT_IDS[family][0]);
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.textContent)).toEqual(
      ACCENT_IDS[family].map((id) => ACCENT_LABELS[id as keyof typeof ACCENT_LABELS]),
    );
    expect(radios.length).toBeGreaterThanOrEqual(6);
    expect(radios.length).toBeLessThanOrEqual(8);
  });

  it('shows each name as visible text and names the radio from it alone, never doubled', () => {
    setup('catppuccin', 'blue');
    for (const id of ACCENT_IDS.catppuccin) {
      const radio = screen.getByTestId(`accent-option-${id}`);
      expect(radio.hasAttribute('aria-label')).toBe(false);
      expect(within(radio).getByText(ACCENT_LABELS[id])).toBeTruthy();
      expect(screen.getAllByRole('radio', { name: ACCENT_LABELS[id] })).toHaveLength(1);
    }
  });

  it('exposes the group test id and an option test id per accent', () => {
    setup('catppuccin', 'blue');
    expect(screen.getByTestId('accent-picker')).toBe(screen.getByRole('radiogroup', { name: 'Accent' }));
    expect(screen.getByTestId('accent-option-lavender')).toHaveProperty('tagName', 'BUTTON');
  });

  it('marks only the resolved accent checked and tabbable, with a non-colour check mark', () => {
    setup('rose-pine', 'pine', 'light');
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'true', 'false', 'false']);
    expect(radios.map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '-1', '-1', '0', '-1', '-1']);
    expect(radios.map((r) => r.querySelector('svg') !== null)).toEqual([false, false, false, true, false, false]);
  });

  it.each(['dark', 'light'] as const)('paints each swatch with the %s table colour', (mode) => {
    setup('nord', 'frost', mode);
    for (const id of ACCENT_IDS.nord) {
      const swatch = screen.getByTestId(`accent-option-${id}`).querySelector<HTMLElement>('[data-swatch]');
      expect(swatch?.style.background).toBe(hex(ACCENT_TABLE.nord[id][mode].accent));
    }
  });

  it('click selects that accent', () => {
    const { onSelect } = setup('default', 'blue');
    fireEvent.click(screen.getByRole('radio', { name: 'Pink' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('pink');
  });

  it('arrow keys move selection with wrap and focus the new radio; other keys do nothing', () => {
    const { onSelect } = setup('default', 'blue');
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Blue' }), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith('purple');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Purple' }));
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Blue' }), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith('cyan');
    onSelect.mockClear();
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Blue' }), { key: 'Tab' });
    expect(onSelect).not.toHaveBeenCalled();
  });
});

function hex(value: string): string {
  const el = document.createElement('span');
  el.style.background = value;
  return el.style.background;
}
