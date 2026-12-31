/** The tickets a branch can be started from: my open ones, or what matches the words in the search field. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@renderer/api';
import type { TicketChoices } from '@shared/metaproject-contract';
import { useMetaprojectSession } from './session';
import { useLoad, type Load } from './useAssignment';
import type { LinkedFolder } from './useTickets';

/** Long enough not to ask at every letter. */
const PAUSE_MS = 250;

export function useTicketChoices({ projectId }: LinkedFolder, words: string) {
  const { snapshot } = useMetaprojectSession();
  const epoch = snapshot?.phase === 'signed-in' ? snapshot.epoch : null;
  const wanted = words.trim();
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(wanted), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const last = useRef<TicketChoices | null>(null);
  const load = useCallback(async (): Promise<Load<TicketChoices>> => {
    if (epoch === null) return { kind: 'error', reason: 'signed-out' };
    const result = await api.invoke('metaproject:tickets-list', { projectId, epoch, ...(asked && { words: asked }) });
    if (!result.ok) return { kind: 'error', reason: result.reason };
    last.current = result.value;
    return { kind: 'loaded', value: result.value };
  }, [projectId, epoch, asked]);
  const { state, reload } = useLoad(`${epoch}:${projectId}:${asked}`, load);
  // The list stays while the next one loads, so it does not jump under the pointer.
  const choices = state.kind === 'loaded' ? state.value : state.kind === 'loading' ? last.current : null;
  return { asked, choices, busy: state.kind === 'loading' || asked !== wanted, failure: state.kind === 'error' ? state.reason : null, reload };
}
