import { SettingsSection, Switch } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { useNotificationsBoard } from '@renderer/components/settings/board-settings';

/** Settings > Notifications tab: the "When Claude needs input" and "When Claude finishes" switches. Reads and saves only the two notify keys. */
export function NotificationsPanel() {
  const board = useNotificationsBoard();
  return (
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
  );
}
