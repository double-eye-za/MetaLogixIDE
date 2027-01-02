import { useEffect, useRef, useState } from 'react';
import { UPDATE_COPY, type UpdateState } from '@shared/updates-contract';
import { api } from '@renderer/api';
import { toast } from './useToasts';

/** Follows what main knows about new versions and says once per version that there is one. Null until main has answered. */
export function useUpdates(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  const pushed = useRef(false);
  const told = useRef<string | null>(null);

  useEffect(() => {
    const off = api.on('updates:changed', (next) => {
      pushed.current = true;
      setState(next);
      if (next.phase !== 'available' || !next.next || told.current === next.next) return;
      told.current = next.next;
      // Whoever has the dialog open reads it there.
      if (!document.querySelector('[data-updates-open]')) toast(UPDATE_COPY.found(next.next), { detail: UPDATE_COPY.foundDetail, timeoutMs: 12_000 });
    });
    void api.invoke('updates:get', undefined).then((first) => { if (!pushed.current) setState(first); }).catch(() => undefined);
    return off;
  }, []);
  return state;
}
