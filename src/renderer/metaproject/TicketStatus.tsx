/** The state of a ticket: a dot for the glance and the name of its column. */
import type { MetaprojectTicket } from '@shared/metaproject-contract';

const dot: Record<MetaprojectTicket['column']['kind'], string> = {
  backlog: 'border border-[--text-muted]',
  todo: 'bg-[--text-muted]',
  progress: 'bg-[--hue-yellow]',
  review: 'bg-[--hue-purple]',
  testing: 'bg-[--hue-cyan]',
  done: 'bg-[--hue-green]',
  canceled: 'bg-[--text-muted]/40',
};

export function TicketStatus({ column }: Pick<MetaprojectTicket, 'column'>): React.JSX.Element {
  return <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[--text-muted]">
    <span aria-hidden className={`inline-block shrink-0 h-1.5 w-1.5 rounded-full ${dot[column.kind]}`} />
    <span className="truncate">{column.name}</span>
  </span>;
}
