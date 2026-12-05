import { useState } from 'react';
import { SettingsSection, Switch } from '@renderer/components/settings/primitives';
import { SETTINGS_TAB_COPY } from '@renderer/components/settings/settings-tabs-contract';
import { useAgentsBoard } from '@renderer/components/settings/board-settings';
import { ACTIVITY_LOG_COPY, ACTIVITY_LOG_SETTING, ACTIVITY_LOG_TESTIDS } from '@renderer/activity-log-contract';
import { AGENT_CHAT_COPY, AGENT_CHAT_TESTIDS } from '@renderer/agent-chat-contract';

/** Settings > Agents tab: the IDE-wide Agent chat switch (restart notice, save error) in one section and the "Record agent activity" switch in another. Reads and saves only those two keys. */
export function AgentsPanel() {
  const board = useAgentsBoard();
  return (
    <div className="flex flex-col gap-[30px]">
      <SettingsSection title={SETTINGS_TAB_COPY.sections.agentChat}>
        <AgentChatSwitch checked={board.agentChat} onSave={board.saveAgentChat} />
      </SettingsSection>
      <SettingsSection title={SETTINGS_TAB_COPY.sections.activity}>
        <div className="flex flex-col gap-1">
          <Switch
            label={SETTINGS_TAB_COPY.recordAgentActivity}
            ariaLabel={ACTIVITY_LOG_COPY.ariaLabel}
            testId={ACTIVITY_LOG_TESTIDS.toggle}
            checked={board.activityLog}
            onChange={(v) => board.update(ACTIVITY_LOG_SETTING, v)}
          />
          <span className="text-xs text-[--text-muted]">{ACTIVITY_LOG_COPY.hint}</span>
        </div>
      </SettingsSection>
    </div>
  );
}

/** The IDE-wide Agent chat switch with its hint. Shows the restart notice once a save has changed the value (kept until unmount) and a save error, cleared by the next successful save, while the switch keeps its previous value. */
function AgentChatSwitch({ checked, onSave }: { readonly checked: boolean; readonly onSave: (on: boolean) => Promise<boolean> }) {
  const [notice, setNotice] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = (on: boolean): void => {
    onSave(on).then((changed) => { setFailed(false); if (changed) setNotice(true); }, () => setFailed(true));
  };
  return (
    <div className="flex flex-col gap-1">
      <Switch
        label={AGENT_CHAT_COPY.ideLabel}
        ariaLabel={AGENT_CHAT_COPY.ideAriaLabel}
        testId={AGENT_CHAT_TESTIDS.ideToggle}
        checked={checked}
        onChange={save}
      />
      <span className="text-xs text-[--text-muted]">{AGENT_CHAT_COPY.ideHint}</span>
      <div role="status" aria-live="polite">
        {notice && <p className="text-xs text-[--text-muted]" data-testid={AGENT_CHAT_TESTIDS.ideNotice}>{AGENT_CHAT_COPY.notice}</p>}
      </div>
      {failed && <p role="alert" className="text-xs text-[--hue-orange-text]" data-testid={AGENT_CHAT_TESTIDS.ideError}>{AGENT_CHAT_COPY.saveFailed}</p>}
    </div>
  );
}
