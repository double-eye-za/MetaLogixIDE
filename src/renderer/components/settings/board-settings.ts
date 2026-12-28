/** Settings board state, one loader and hook per tab so each reads only the keys it shows: General (status bar, ports, three numbers), Agents (Agent chat, activity log) and Notifications (two notify switches). `update` sets a value locally and saves it; `saveAgentChat` saves first, resolves true only when the stored value changed and rejects when the write fails. */
import { useEffect, useState } from 'react';
import type { SettingsMap } from '@shared/types';
import { api } from '@renderer/api';
import { ACTIVITY_LOG_SETTING } from '@renderer/activity-log-contract';
import { AGENT_CHAT_SETTING } from '@renderer/agent-chat-contract';
import { resolveAgentChat } from '@shared/agent-chat';

export interface GeneralBoardValues {
  readonly cap: number | null;
  readonly scanDepth: number | null;
  readonly maxWatched: number | null;
  readonly showStatusBar: boolean;
  readonly showPorts: boolean;
  readonly restoreShellsOnLaunch: boolean;
}

export interface AgentsBoardValues {
  readonly activityLog: boolean;
  readonly agentChat: boolean;
}

export interface NotificationsBoardValues {
  readonly notifyNeedsInput: boolean;
  readonly notifyFinished: boolean;
}

type GeneralKey = 'keep_alive_cap' | 'scan_depth' | 'max_watched_paths' | 'show_status_bar' | 'show_status_bar_ports' | 'restore_shells_on_launch';
type NotifyKey = 'notify_claude_needs_input' | 'notify_claude_finished';

const GENERAL_INITIAL: GeneralBoardValues = { cap: null, scanDepth: null, maxWatched: null, showStatusBar: true, showPorts: true, restoreShellsOnLaunch: false };
const AGENTS_INITIAL: AgentsBoardValues = { activityLog: true, agentChat: true };
const NOTIFY_INITIAL: NotificationsBoardValues = { notifyNeedsInput: true, notifyFinished: true };

const GENERAL_FIELD: Readonly<Record<GeneralKey, keyof GeneralBoardValues>> = {
  keep_alive_cap: 'cap',
  scan_depth: 'scanDepth',
  max_watched_paths: 'maxWatched',
  show_status_bar: 'showStatusBar',
  show_status_bar_ports: 'showPorts',
  restore_shells_on_launch: 'restoreShellsOnLaunch',
};

const NOTIFY_FIELD: Readonly<Record<NotifyKey, keyof NotificationsBoardValues>> = {
  notify_claude_needs_input: 'notifyNeedsInput',
  notify_claude_finished: 'notifyFinished',
};

const read = (key: keyof SettingsMap) => api.invoke('settings:get', { key });
const save = <K extends keyof SettingsMap>(key: K, value: SettingsMap[K]): void => {
  void api.invoke('settings:set', { key, value });
};

/** Loads the General tab's six settings keys in one batch. */
export async function loadBoard(): Promise<GeneralBoardValues> {
  const [c, d, w, sp, sb, rs] = await Promise.all([
    read('keep_alive_cap'),
    read('scan_depth'),
    read('max_watched_paths'),
    read('show_status_bar_ports'),
    read('show_status_bar'),
    read('restore_shells_on_launch'),
  ]);
  return {
    cap: c.value as number,
    scanDepth: d.value as number,
    maxWatched: w.value as number,
    showPorts: (sp.value as boolean) ?? true,
    showStatusBar: (sb.value as boolean) ?? true,
    restoreShellsOnLaunch: (rs.value as boolean) ?? false,
  };
}

/** Loads the Agents tab's two settings keys; Agent chat and activity log read as on unless stored false. */
export async function loadAgentsBoard(): Promise<AgentsBoardValues> {
  const [al, ac] = await Promise.all([read(ACTIVITY_LOG_SETTING), read(AGENT_CHAT_SETTING)]);
  return { activityLog: al.value !== false, agentChat: resolveAgentChat(ac.value, null) };
}

/** Loads the Notifications tab's two settings keys, defaulting both on. */
export async function loadNotificationsBoard(): Promise<NotificationsBoardValues> {
  const [ni, nf] = await Promise.all([read('notify_claude_needs_input'), read('notify_claude_finished')]);
  return { notifyNeedsInput: (ni.value as boolean) ?? true, notifyFinished: (nf.value as boolean) ?? true };
}

function useLoaded<V>(initial: V, load: () => Promise<V>) {
  const [values, setValues] = useState<V>(initial);
  useEffect(() => { void load().then(setValues); }, [load]);
  return [values, setValues] as const;
}

/** General tab state: the five General keys plus `update`, which sets locally and saves. */
export function useBoardSettings() {
  const [values, setValues] = useLoaded(GENERAL_INITIAL, loadBoard);
  function update<K extends GeneralKey>(key: K, value: SettingsMap[K]): void {
    setValues((prev) => ({ ...prev, [GENERAL_FIELD[key]]: value }));
    save(key, value);
  }
  return { ...values, update };
}

/** Notifications tab state: the two notify switches plus `update`. */
export function useNotificationsBoard() {
  const [values, setValues] = useLoaded(NOTIFY_INITIAL, loadNotificationsBoard);
  function update<K extends NotifyKey>(key: K, value: SettingsMap[K]): void {
    setValues((prev) => ({ ...prev, [NOTIFY_FIELD[key]]: value }));
    save(key, value);
  }
  return { ...values, update };
}

/** Agents tab state: the activity log switch via `update`, and Agent chat via `saveAgentChat` (save first, then local; resolves true only on a changed value, rejects on a failed write). */
export function useAgentsBoard() {
  const [values, setValues] = useLoaded(AGENTS_INITIAL, loadAgentsBoard);

  function update(key: typeof ACTIVITY_LOG_SETTING, value: boolean): void {
    setValues((prev) => ({ ...prev, activityLog: value }));
    save(key, value);
  }

  async function saveAgentChat(on: boolean): Promise<boolean> {
    if (on === values.agentChat) return false;
    await api.invoke('settings:set', { key: AGENT_CHAT_SETTING, value: on });
    setValues((prev) => ({ ...prev, agentChat: on }));
    return true;
  }

  return { ...values, update, saveAgentChat };
}
