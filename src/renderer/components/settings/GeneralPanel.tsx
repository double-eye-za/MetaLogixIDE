import { useId } from 'react';
import { SettingRow, SettingsSection, Switch, WorkspaceNumber } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { useBoardSettings } from '@renderer/components/settings/board-settings';

/** Settings > General tab: the status bar and ports switches, Keep-alive cap, Root scan depth and Max watched paths in one Workspace section. Reads and saves only those five keys. */
export function GeneralPanel() {
  const id = useId();
  const board = useBoardSettings();
  return (
    <SettingsSection title={SETTINGS_TAB_COPY.sections.workspace}>
      <Switch
        label="Show the status bar"
        ariaLabel="Show the status bar"
        testId="show-status-bar-toggle"
        checked={board.showStatusBar}
        onChange={(v) => board.update('show_status_bar', v)}
      />
      <Switch
        label="Show ports in the status bar"
        ariaLabel="Show ports in the status bar"
        testId="show-status-bar-ports-toggle"
        checked={board.showPorts}
        onChange={(v) => board.update('show_status_bar_ports', v)}
      />
      <SettingRow label="Keep-alive cap" hint="Shells kept running at once; the oldest is closed first." htmlFor={`${id}-cap`}>
        <WorkspaceNumber id={`${id}-cap`} value={board.cap} min={1} max={20} onChange={(v) => board.update('keep_alive_cap', v)} />
      </SettingRow>
      <SettingRow label="Root scan depth" hint="Folder levels below a root that count as projects." htmlFor={`${id}-depth`}>
        <WorkspaceNumber id={`${id}-depth`} value={board.scanDepth} min={1} max={4} onChange={(v) => board.update('scan_depth', v)} />
      </SettingRow>
      <SettingRow label="Max watched paths" hint="File-watcher limit across all roots." htmlFor={`${id}-watch`}>
        <WorkspaceNumber id={`${id}-watch`} value={board.maxWatched} min={50} max={5000} step={50} onChange={(v) => board.update('max_watched_paths', v)} />
      </SettingRow>
      <Switch
        label="Bring my shells back when the IDE starts"
        ariaLabel="Bring my shells back when the IDE starts"
        testId="restore-shells-on-launch-toggle"
        checked={board.restoreShellsOnLaunch}
        onChange={(v) => board.update('restore_shells_on_launch', v)}
      />
    </SettingsSection>
  );
}
