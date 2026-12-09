import { useId } from 'react';
import { SettingRow, SettingsSection, Switch, WorkspaceNumber } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { useNotificationsBoard } from '@renderer/components/settings/board-settings';
import { AWAY_IDLE_MAX, AWAY_IDLE_MIN, useAwayBoard } from '@renderer/components/settings/away-settings';

/** Settings > Notifications tab: the "When Claude needs input" and "When Claude finishes" switches, then the "While you were away" group. */
export function NotificationsPanel() {
  const board = useNotificationsBoard();
  return (
    <div className="flex flex-col gap-[30px]">
      <SettingsSection title={SETTINGS_TAB_COPY.sections.notifications}>
        <Switch
          label="When Claude needs input"
          ariaLabel="Notify when Claude needs input"
          testId="notify-needs-input-toggle"
          checked={board.notifyNeedsInput}
          onChange={(v) => board.update('notify_claude_needs_input', v)}
        />
        <Switch
          label="When Claude finishes"
          ariaLabel="Notify when Claude finishes"
          testId="notify-finished-toggle"
          checked={board.notifyFinished}
          onChange={(v) => board.update('notify_claude_finished', v)}
        />
      </SettingsSection>
      <AwaySection />
    </div>
  );
}

/** What to keep and show for notices that arrive while you are elsewhere. */
function AwaySection() {
  const id = useId();
  const away = useAwayBoard();
  return (
    <SettingsSection title="While you were away" hint="Notices for sessions you were not looking at stay in the bell in the status bar until you see them.">
      <Switch
        label="Show what I missed when I come back"
        ariaLabel="Show what I missed when I come back"
        testId="away-show-missed-toggle"
        checked={away.showMissed}
        onChange={(v) => away.update('missed_notices_enabled', v)}
      />
      <SettingRow label="Count me as away after (minutes)" hint="No keyboard or mouse use for this long." htmlFor={`${id}-idle`}>
        <WorkspaceNumber id={`${id}-idle`} value={away.idleMinutes} min={AWAY_IDLE_MIN} max={AWAY_IDLE_MAX} onChange={(v) => away.update('missed_notices_idle_minutes', v)} />
      </SettingRow>
      <Switch
        label="Flash taskbar and show a count"
        ariaLabel="Flash taskbar and show a count"
        testId="away-taskbar-toggle"
        checked={away.taskbarSignals}
        onChange={(v) => away.update('taskbar_signals_enabled', v)}
      />
      <Switch
        label="Keep 'needs input' pop-ups on screen until dismissed"
        ariaLabel="Keep needs input pop-ups on screen until dismissed"
        testId="away-sticky-toggle"
        checked={away.stickyNeedsInput}
        onChange={(v) => away.update('sticky_needs_input_toasts', v)}
      />
    </SettingsSection>
  );
}
