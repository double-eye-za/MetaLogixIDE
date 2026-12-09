/** Wire types for the "While you were away" inbox: notices a person had no chance to see. */

/** Which kind of Claude notice was missed. */
export type MissedNoticeKind = 'needs-input' | 'finished';

/** One shell's latest unseen notice. */
export interface MissedNotice {
  projectId: number;
  shellIndex: number;
  projectName: string;
  /** Project name with the tab position when several tabs are open, as notification titles show it. */
  place: string;
  /** The shell's tab label (e.g. "Claude"); null when the shell is not a live tab. */
  tabLabel: string | null;
  kind: MissedNoticeKind;
  headline: string;
  body: string;
  /** Epoch ms when the notice was recorded. */
  at: number;
}

/** What the renderer is told whenever the inbox changes. */
export interface MissedNoticesSnapshot {
  notices: MissedNotice[];
}
