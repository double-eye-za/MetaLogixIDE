/** Suggests the name of a branch for a ticket, in the form `parseBranchTicketKey` finds the ticket in again. */

export const BRANCH_TYPES = ['feat', 'fix', 'perf', 'refactor', 'docs', 'test', 'build', 'chore'] as const;
/** What a branch is for. Empty for a name that starts with something else. */
export type BranchType = (typeof BRANCH_TYPES)[number] | '';

/** Long enough to tell branches apart, short enough for a status bar and for a folder on Windows. */
const MAX_TITLE = 40;

/** `feat/mpe-633-short-title` */
export function suggestBranchName(type: BranchType, { key, title }: { readonly key: string; readonly title: string }): string {
  return withBranchType([key.toLowerCase(), titleSlug(title)].filter(Boolean).join('-'), type);
}

export function branchType(name: string): BranchType {
  const [first, ...rest] = name.split('/');
  return rest.length ? BRANCH_TYPES.find(type => type === first) ?? '' : '';
}

/** Changes only the type, so that nobody loses what they wrote behind it. */
export function withBranchType(name: string, type: BranchType): string {
  const current = branchType(name);
  const rest = current ? name.slice(current.length + 1) : name;
  return type ? `${type}/${rest}` : rest;
}

function titleSlug(title: string): string {
  const words = title.normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ß', 'ss').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (words.length <= MAX_TITLE) return words;
  const cut = words.slice(0, MAX_TITLE + 1);
  const end = cut.lastIndexOf('-');
  return end > 0 ? cut.slice(0, end) : words.slice(0, MAX_TITLE);
}
