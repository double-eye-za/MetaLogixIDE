// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSectionPanel } from '@renderer/components/settings/SettingsSectionPanel';
import { SETTINGS_NAV_ITEMS, type SettingsSection } from '@renderer/components/settings/nav-icons';
import type { EnvDrafts } from '@renderer/hooks/useEnvDrafts';

const stub = vi.hoisted(() => (name: string) => {
  const Stub = () => <div data-testid={`panel-${name}`} />;
  return Stub;
});
vi.mock('@renderer/components/settings/GeneralPanel', () => ({ GeneralPanel: stub('general') }));
vi.mock('@renderer/components/settings/AppearancePanel', () => ({ AppearancePanel: stub('appearance') }));
vi.mock('@renderer/components/settings/TerminalPanel', () => ({ TerminalPanel: stub('terminal') }));
vi.mock('@renderer/components/settings/AgentsPanel', () => ({ AgentsPanel: stub('agents') }));
vi.mock('@renderer/components/settings/NotificationsPanel', () => ({ NotificationsPanel: stub('notifications') }));
vi.mock('@renderer/components/settings/RootsPanel', () => ({ RootsPanel: stub('roots') }));
vi.mock('@renderer/components/settings/LaunchPanel', () => ({ LaunchPanel: stub('launch') }));
vi.mock('@renderer/components/settings/EnvironmentPanel', () => ({ EnvironmentPanel: stub('env') }));
vi.mock('@renderer/components/settings/MetaprojectPanel', () => ({ MetaprojectPanel: stub('metaproject') }));
vi.mock('@renderer/components/settings/P2PSettings', () => ({ P2PSettings: stub('p2p') }));

afterEach(cleanup);

function panel(section: SettingsSection) {
  return render(
    <SettingsSectionPanel
      section={section}
      envDrafts={{} as EnvDrafts}
      fontDiscovery={{ status: 'idle' }}
      onLoadInstalledFonts={async () => undefined}
    />,
  );
}

describe('SettingsSectionPanel routing (AC1, AC2)', () => {
  it.each(SETTINGS_NAV_ITEMS.map((i) => i.section))('renders exactly the %s panel', (section) => {
    const { container } = panel(section);
    const ids = [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid'));
    expect(ids).toEqual([`panel-${section}`]);
  });

  it('covers the 10 nav sections', () => {
    expect(SETTINGS_NAV_ITEMS).toHaveLength(10);
  });
});
