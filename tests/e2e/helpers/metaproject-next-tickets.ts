import { z } from 'zod';

type Kind = 'backlog' | 'todo' | 'progress' | 'review' | 'testing' | 'done' | 'canceled';
export interface FixtureTicket {
  readonly id: string;
  key: string;
  title: string;
  project: string;
  column: { name: string; kind: Kind };
  who: string | null;
  mine: boolean;
  epic: string | null;
  due: string | null;
  priority: 'urgent' | 'high' | 'normal' | 'low';
  steps: { passed: number; all: number };
  address: string;
}
export type Answer = { readonly status: number; readonly body: object };

const TODO = { name: 'To do', kind: 'todo' } as const;
const PROGRESS = { name: 'In progress', kind: 'progress' } as const;

function ticket(key: string, title: string, more: Partial<FixtureTicket> = {}): FixtureTicket {
  return {
    id: `ticket-${key.toLowerCase()}`,
    key,
    title,
    project: 'Billing',
    column: TODO,
    who: 'Nora',
    mine: true,
    epic: null,
    due: null,
    priority: 'normal',
    steps: { passed: 0, all: 0 },
    address: `/ticket/${key}`,
    ...more,
  };
}

/** Number 30 exists in both companies, so the server addresses these two by their ids. */
const TWINS = {
  Billing: '0192f0c1-7a10-7000-8000-000000000301',
  Bicycles: '0192f0c1-7a10-7000-8000-000000000302',
};
const twin = (project: keyof typeof TWINS, title: string) =>
  ticket('BIL-30', title, { id: TWINS[project], project, address: `/ticket/${TWINS[project]}` });

const NUMBER = /^[A-Z]{2,10}-[1-9]\d{0,5}$/;
const startShape = z.strictObject({ ticket: z.string().min(1) });
const refused = (status: number, refusal?: string): Answer => ({
  status,
  body: refusal ? { refusal } : { code: 'REFUSED' },
});

/** Contract-derived fake of the ticket routes. A test may change what stands in it, as other people would. */
export function fixtureTickets(projects: Record<string, string>) {
  const tickets = [
    ticket('BIL-7', 'Show the due date on every invoice, also in the list for the month', {
      due: '2027-01-15',
      priority: 'high',
      steps: { passed: 1, all: 3 },
    }),
    ticket('BIL-9', 'Round amounts the same way everywhere', { column: PROGRESS }),
    ticket('OPS-3', 'Renew the certificate', { project: 'Operations' }),
    ticket('BIL-20', 'Send reminders on Mondays', { who: 'Jonas', mine: false }),
    twin('Billing', 'Number invoices without gaps'),
    twin('Bicycles', 'Order new chains'),
  ];
  /** Numbers of tickets that moved, with the number they have now. */
  const moved: Record<string, string> = { 'OLD-4': 'BIL-9' };
  /** Tickets this person sees but may not work on. */
  const seeOnly = new Set<string>();
  const started: string[] = [];

  function read(query: URLSearchParams): Answer {
    const { key, keys, mine, q, project, ...unknown } = Object.fromEntries(query);
    const name = project === undefined ? undefined : projects[project];
    if (Object.keys(unknown).length || (project !== undefined && !name)) return refused(400);
    if ([key, keys, mine, q].filter((question) => question !== undefined).length !== 1)
      return refused(400);
    const numbers = (keys ?? key)?.split(',');
    if (numbers) {
      if (numbers.length > (keys ? 100 : 1) || !numbers.every((number) => NUMBER.test(number)))
        return refused(400);
      const found = numbers.flatMap((asked) => {
        const same = tickets.filter((candidate) => candidate.key === (moved[asked] ?? asked));
        const hit = same.find((candidate) => candidate.project === name) ?? same[0];
        return hit ? [{ asked, ticket: hit }] : [];
      });
      if (keys) return { status: 200, body: { found } };
      return found[0]
        ? { status: 200, body: { ticket: found[0].ticket } }
        : { status: 404, body: {} };
    }
    if (mine !== '1' && q === undefined) return refused(400);
    const words = q?.toLowerCase();
    const open = tickets.filter((candidate) =>
      words === undefined
        ? candidate.mine && !['done', 'canceled'].includes(candidate.column.kind)
        : `${candidate.key} ${candidate.title}`.toLowerCase().includes(words) &&
          !seeOnly.has(candidate.id),
    );
    return {
      status: 200,
      body: { tickets: open.filter((candidate) => !name || candidate.project === name) },
    };
  }

  function start(body: unknown): Answer {
    const input = startShape.safeParse(body);
    if (!input.success) return refused(400);
    const found = tickets.find((candidate) => candidate.id === input.data.ticket);
    if (!found) return { status: 404, body: {} };
    if (seeOnly.has(found.id)) return refused(403, 'rights');
    if (['done', 'canceled'].includes(found.column.kind)) return refused(409, 'closed');
    found.column = PROGRESS;
    if (found.who === null) Object.assign(found, { who: 'Nora', mine: true });
    started.push(found.key);
    return { status: 200, body: { ticket: found } };
  }

  return { all: tickets, seeOnly, started, read, start };
}
