/**
 * Extracts a metaproject ticket identifier (e.g. `MPBL-123`) from a git branch name so
 * the IDE can link the branch back to its ticket. Matches the server's branch matcher
 * (`smart_ticket_match_branch` in markdown-editor/app/ai/tools/handlers/smart.py), with
 * the same project-key shape (2–10 ASCII letters) and number range (1–6 digits), so
 * both sides agree on which branches point at a ticket.
 */

export interface TicketKey {
  /** Canonical uppercase project key: `MPBL`, `METAI`. */
  projectKey: string;
  /** 1–6 digit ticket number. */
  number: number;
  /** `<KEY>-<N>` in canonical case; use this as the display identifier. */
  identifier: string;
}

// 2–10 letters, a dash or underscore, 1–6 digits. Word boundaries on both sides so
// `foo-MPBL-123` and `MPBL-123extra` don't match. Case-insensitive; we uppercase below.
const BRANCH_TICKET_RE = /(?:^|[^A-Za-z0-9])([A-Za-z]{2,10})[-_](\d{1,6})(?=$|[^A-Za-z0-9])/;

export function parseBranchTicketKey(branch: string): TicketKey | null {
  const m = BRANCH_TICKET_RE.exec(branch);
  if (!m) return null;
  const projectKey = m[1]!.toUpperCase();
  const number = Number(m[2]!);
  if (!Number.isInteger(number) || number < 1) return null;
  return { projectKey, number, identifier: `${projectKey}-${number}` };
}
