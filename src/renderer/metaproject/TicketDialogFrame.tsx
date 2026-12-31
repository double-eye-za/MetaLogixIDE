/** The dialog around both steps of starting a branch from a ticket. */
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ModalFrame } from '@renderer/components/ModalFrame';
import { useDialogFocus } from '@renderer/hooks/useDialogFocus';
import { TICKET_TESTIDS as IDS } from './ticket-copy';

interface Props {
  readonly title: string;
  /** While something is being created the dialog cannot be closed. */
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export const dialogButton = 'min-h-11 px-4 rounded-lg text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent] disabled:opacity-50';

/** The control marked with `data-first-field` gets the focus. Each step mounts its own frame, so that holds for both. */
export function TicketDialogFrame({ title, busy = false, onClose, children }: Props): React.JSX.Element {
  const panelRef = useRef<HTMLElement>(null);
  const trapFocus = useDialogFocus(panelRef);
  const titleId = useId();
  useEffect(() => { panelRef.current?.querySelector<HTMLElement>('[data-first-field]')?.focus(); }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    trapFocus(event);
    if (event.key === 'Escape' && !busy) { event.stopPropagation(); onClose(); }
  };
  return createPortal(
    <ModalFrame testId={IDS.dialog} tier="modal" motion="none" layerClassName="flex items-center justify-center p-4" onDismiss={busy ? undefined : onClose}>
      <section ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy} tabIndex={-1} onKeyDown={onKeyDown}
        className="modal-sheet w-full min-w-0 max-w-lg max-h-full overflow-y-auto outline-none p-5 space-y-4 text-base text-[--text]">
        <h2 id={titleId} className="font-semibold">{title}</h2>
        {children}
      </section>
    </ModalFrame>,
    document.body,
  );
}
