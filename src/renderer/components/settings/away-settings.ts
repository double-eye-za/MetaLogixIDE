/** Settings state for the "While you were away" group on the Notifications tab: four keys read and saved on their own so the two notify switches stay untouched. */
import { useEffect, useState } from 'react';
import type { SettingsMap } from '@shared/types';
import { api } from '@renderer/api';

export interface AwayBoardValues {
  readonly showMissed: boolean;
  readonly idleMinutes: number;
  readonly taskbarSignals: boolean;
  readonly stickyNeedsInput: boolean;
}

type AwayKey = 'missed_notices_enabled' | 'missed_notices_idle_minutes' | 'taskbar_signals_enabled' | 'sticky_needs_input_toasts';

export const AWAY_IDLE_MIN = 1;
export const AWAY_IDLE_MAX = 240;
const AWAY_INITIAL: AwayBoardValues = { showMissed: true, idleMinutes: 5, taskbarSignals: true, stickyNeedsInput: true };

const AWAY_FIELD: Readonly<Record<AwayKey, keyof AwayBoardValues>> = {
  missed_notices_enabled: 'showMissed',
  missed_notices_idle_minutes: 'idleMinutes',
  taskbar_signals_enabled: 'taskbarSignals',
  sticky_needs_input_toasts: 'stickyNeedsInput',
};

const read = (key: AwayKey) => api.invoke('settings:get', { key });

/** Loads the four away keys; switches read as on unless stored false, and the idle minutes default to 5. */
export async function loadAwayBoard(): Promise<AwayBoardValues> {
  const [on, mins, bar, sticky] = await Promise.all([
    read('missed_notices_enabled'), read('missed_notices_idle_minutes'), read('taskbar_signals_enabled'), read('sticky_needs_input_toasts'),
  ]);
  const minutes = Number(mins.value);
  return {
    showMissed: on.value !== false,
    idleMinutes: Number.isFinite(minutes) && minutes >= AWAY_IDLE_MIN ? minutes : AWAY_INITIAL.idleMinutes,
    taskbarSignals: bar.value !== false,
    stickyNeedsInput: sticky.value !== false,
  };
}

/** Away group state plus `update`, which sets a value locally and saves it. */
export function useAwayBoard() {
  const [values, setValues] = useState<AwayBoardValues>(AWAY_INITIAL);
  useEffect(() => { void loadAwayBoard().then(setValues); }, []);
  function update<K extends AwayKey>(key: K, value: SettingsMap[K]): void {
    setValues((prev) => ({ ...prev, [AWAY_FIELD[key]]: value }));
    void api.invoke('settings:set', { key, value });
  }
  return { ...values, update };
}
