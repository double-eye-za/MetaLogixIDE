/** Brings a remembered account back as soon as the network or the person is back. Main tries on its own, too, but seldom. */
import { useEffect, useRef } from 'react';
import { api } from '@renderer/api';
import type { MetaprojectSessionSnapshot } from '@shared/metaproject-contract';

/** Windows get the focus often, for example with every click out of the board. */
const PAUSE_MS = 10_000;

/** A remembered account that only waits for the server. Asking for a password would not help then. */
export function waitsForServer(snapshot: MetaprojectSessionSnapshot | null): boolean {
  return snapshot?.phase === 'signed-out' && snapshot.retryRestore === true
    && (snapshot.reason === 'network' || snapshot.reason === 'unavailable' || snapshot.reason === 'throttled');
}

export function useRecovery(snapshot: MetaprojectSessionSnapshot | null): void {
  const epoch = snapshot && waitsForServer(snapshot) ? snapshot.epoch : null;
  const last = useRef(-PAUSE_MS);
  useEffect(() => {
    if (epoch === null) return;
    const retry = () => {
      if (performance.now() - last.current < PAUSE_MS) return;
      last.current = performance.now();
      // The outcome arrives as the next account state.
      void api.invoke('metaproject:session-retry', { epoch }).catch(() => undefined);
    };
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => { window.removeEventListener('online', retry); window.removeEventListener('focus', retry); };
  }, [epoch]);
}
