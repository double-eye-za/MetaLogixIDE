/**
 * Settings tabs contract: user-facing strings and test ids shared by the Settings panels and the
 * e2e specs (spec AC1–AC8). Nav labels live in SETTINGS_NAV_ITEMS (nav-icons.tsx).
 */

export const SETTINGS_TAB_COPY = {
  /** Section headings inside the tabs. */
  sections: {
    theme: 'Theme',
    accent: 'Accent',
    mode: 'Mode',
    window: 'Window',
    frostedGlass: 'Frosted glass',
    uiFont: 'UI font',
    terminalEngine: 'Engine',
    terminalFont: 'Terminal font',
    terminalLayout: 'Padding',
    terminalFrost: 'Terminal frost',
    agentChat: 'Agent chat',
    activity: 'Activity',
    notifications: 'Notifications',
    statusBar: 'Status bar',
    workspace: 'Workspace',
  },
  themeGroupLabel: 'Theme',
  accentGroupLabel: 'Accent',
  /** Hint under Terminal frost and Custom opacity while Frosted chrome is off (AC4). */
  terminalFrostDisabledHint: 'Needs Frosted chrome (Appearance > Frosted chrome)',
  fontHint: 'Pick an installed font or type an exact family name.',
  recordAgentActivity: 'Record agent activity',
} as const;

export const SETTINGS_TAB_TESTIDS = {
  themeCard: (family: string) => `theme-card-${family}`,
  accentPicker: 'accent-picker',
  accentOption: (accent: string) => `accent-option-${accent}`,
  /** One id per copy of the font hint (AC8). */
  fontHintAppearance: 'font-hint-appearance',
  fontHintTerminal: 'font-hint-terminal',
} as const;
