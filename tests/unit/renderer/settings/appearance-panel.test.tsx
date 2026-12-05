// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrostPlatformContext } from '@renderer/frost-platform';
import type { FrostPlatform } from '@shared/frosted-glass';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  setMode: vi.fn(),
  setPalette: vi.fn(),
  setAccent: vi.fn(),
  theme: { mode: 'dark', palette: 'rose-pine', effective: 'light', accent: 'pine' } as Record<string, string>,
  fontProps: [] as Record<string, unknown>[],
}));

vi.mock('@renderer/api', () => ({ api: { invoke: mocks.invoke } }));
vi.mock('@renderer/hooks/useTheme', () => ({
  useTheme: () => ({ ...mocks.theme, setMode: mocks.setMode, setPalette: mocks.setPalette, setAccent: mocks.setAccent }),
}));
vi.mock('@renderer/fonts/font-settings-context', () => ({
  useFontSettings: () => ({ uiFontFamily: null, terminalFontFamily: null }),
}));
vi.mock('@renderer/components/FontControl', () => ({
  FontControl: (props: Record<string, unknown>) => {
    mocks.fontProps.push(props);
    return <div data-testid={`font-${String(props.settingKey)}`} />;
  },
}));
vi.mock('@renderer/components/settings/FrostedGlassGroup', () => ({
  FrostedGlassGroup: ({ platform }: { platform: string }) => <div data-testid="frosted-glass-group" data-platform={platform} />,
}));

import { AppearancePanel } from '@renderer/components/settings/AppearancePanel';

const DISCOVERY = { status: 'idle' } as never;

function mount(platform: FrostPlatform | null = 'linux', onLoad = vi.fn(async () => undefined)) {
  render(
    <FrostPlatformContext.Provider value={platform}>
      <AppearancePanel fontDiscovery={DISCOVERY} onLoadInstalledFonts={onLoad} />
    </FrostPlatformContext.Provider>,
  );
  return { onLoad };
}

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue({ value: 80 });
  mocks.fontProps.length = 0;
  Object.assign(mocks.theme, { mode: 'dark', palette: 'rose-pine', effective: 'light', accent: 'pine' });
});
afterEach(cleanup);

describe('AppearancePanel', () => {
  it('lays out theme cards, accent, mode, window opacity, frosted glass and UI font in that order', () => {
    mount();
    const ids = [
      screen.getByTestId('theme-card-default'),
      screen.getByTestId('accent-picker'),
      screen.getByRole('radiogroup', { name: 'Mode' }),
      screen.getByTestId('window-opacity-slider'),
      screen.getByTestId('frosted-glass-group'),
      screen.getByTestId('font-ui_font_family'),
    ];
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i - 1]!.compareDocumentPosition(ids[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('shows five theme cards and picks a family', () => {
    mount();
    expect(screen.getAllByTestId(/^theme-card-/)).toHaveLength(5);
    fireEvent.click(screen.getByTestId('theme-card-nord'));
    expect(mocks.setPalette).toHaveBeenCalledExactlyOnceWith('nord');
  });

  it('shows the active family accents with the resolved one selected and picks an accent', () => {
    mount();
    const group = screen.getByRole('radiogroup', { name: 'Accent' });
    expect(within(group).getAllByRole('radio')).toHaveLength(6);
    expect(within(group).getByRole('radio', { name: 'Pine' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(group).getByRole('radio', { name: 'Iris' }));
    expect(mocks.setAccent).toHaveBeenCalledExactlyOnceWith('iris');
  });

  it('changes mode through the Mode radiogroup', () => {
    mount();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Mode' })).getByRole('radio', { name: /^Light/ }));
    expect(mocks.setMode).toHaveBeenCalledExactlyOnceWith('light');
  });

  it('loads window opacity, and applies a clamped value on change', async () => {
    mount();
    const slider = screen.getByLabelText('Window opacity') as HTMLInputElement;
    await waitFor(() => expect(slider.value).toBe('80'));
    expect(mocks.invoke).toHaveBeenCalledWith('settings:get', { key: 'window_opacity' });
    fireEvent.change(slider, { target: { value: '55' } });
    expect(mocks.invoke).toHaveBeenCalledWith('app:set-window-opacity', { percent: 55 });
    expect(slider.value).toBe('55');
    expect(screen.getByText('55%')).toBeTruthy();
  });

  it('defaults opacity to 100 when nothing is stored', async () => {
    mocks.invoke.mockResolvedValue({ value: null });
    mount();
    await waitFor(() => expect(screen.getByText('100%')).toBeTruthy());
  });

  it.each(['linux', 'mac'] as const)('renders the Frosted glass group for %s with its platform', (platform) => {
    mount(platform);
    expect(screen.getByTestId('frosted-glass-group').getAttribute('data-platform')).toBe(platform);
  });

  it('omits the Frosted glass group when frosted glass does not apply', () => {
    mount(null);
    expect(screen.queryByTestId('frosted-glass-group')).toBeNull();
  });

  it('renders only the UI font control with its hint test id, saving through settings:set-font', async () => {
    const { onLoad } = mount();
    expect(screen.queryByTestId('font-terminal_font_family')).toBeNull();
    expect(screen.getByTestId('font-hint-appearance').textContent).toBe('Pick an installed font or type an exact family name.');
    const props = mocks.fontProps[0]!;
    expect(props.settingKey).toBe('ui_font_family');
    expect(props.onLoadInstalledFonts).toBe(onLoad);
    await (props.onSave as (v: unknown) => Promise<void>)('Inter');
    expect(mocks.invoke).toHaveBeenCalledWith('settings:set-font', { key: 'ui_font_family', value: 'Inter' });
  });
});
