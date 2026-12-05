/**
 * Contrast oracle for the macOS frosted chrome and its frosted-glass levels (spec macos-frosted-chrome AC1,
 * AC2, AC4, AC5, AC9 to AC11, AC14 to AC16, AC19, AC23, AC25, AC31, D13; spec macos-frosted-glass-settings
 * AC7, AC10 to AC17, AC21, AC23, AC25, AC31 to AC33, D8, D14, D16 to D18, D20). A small cascade engine reads
 * the real `styles.css`, `frosted-chrome.css` and `frosted-glass-levels.css`, resolves every custom property
 * on a modelled element tree (html, body, chrome root, sheet, split card, chat column, modal and overlay
 * layers) for each palette × theme combination at every chrome level × terminal level × Reduce transparency
 * state, then flattens the painted layers over a grey sweep of the black-to-white material envelope
 * (`REFERENCE_MATERIALS`). Custom properties resolve where they are declared, as in CSS, so a token captured
 * on `:root` keeps the root value inside a region that overrides its source. Frosted chrome OFF removes
 * `data-platform`, so it is the pre-#38 `BASE` state; the stored level attributes are kept on the root
 * here to prove the stylesheets ignore them. Linux with Frosted chrome ON carries `data-platform="linux"`
 * where macOS carries `"mac"`; the stylesheets gate on the attribute's presence only, and the engine proves
 * every Linux state cascades and resolves exactly as the matching macOS state, so every macOS floor below
 * holds on Linux unchanged (spec linux-wayland-frosted-glass AC9, AC10). A Linux window is always
 * transparent, so with Frosted chrome off its root carries only `data-transparent-window`, and html paints
 * over opaque black, which is what the opaque window showed before (its `#00000000` background drops its
 * alpha); the engine proves every region then equals the pre-change window over black (AC7). Baselines are literals computed at 26eed37 and checked against
 * the engine run without the mac attribute, and `fixtures/frost-6929753.json` records every token this engine
 * resolves at main@6929753, so Subtle is proven equal to that release. Every coloured text and indicator on
 * the chrome is inventoried in `CHROME_PAINT` and held to its floor (D16, D17); a source scan of the chrome
 * components proves the inventory complete. AC21: no per-material case is needed, because every vibrancy
 * material paints some sRGB colour, each composite channel is affine in the matching backdrop channel, so a
 * composite's luminance is monotonic in each backdrop channel and its range is bounded by the black and white
 * composites the envelope samples; the grey sweep between them covers the non-monotonic contrast in between.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONTRAST_GRAPHIC, CONTRAST_TEXT, REFERENCE_MATERIALS } from '@renderer/markdown/mermaid/paletteContract';
import { FROST_ATTR, type SheetContent } from '@renderer/frosted-chrome-contract';
import {
  CHROME_FROST_LEVELS,
  TERMINAL_FROST_LEVELS,
  type ChromeFrostLevel,
  type TerminalFrostLevel,
} from '@shared/frosted-glass';
import { gitStatusTextClass } from '@renderer/git-status-style';
import { ROOT_HUE_TOKENS, rootHueColour } from '@renderer/root-hue';
import type { ThemeFamily } from '@renderer/theme/theme-contract';
import tailwindColors from 'tailwindcss/colors';
import { hex, luminance, ratio } from './helpers/modal-composite';
import {
  ALL_COMBOS,
  BASE,
  ENVELOPE,
  ENVELOPE_HI,
  ENVELOPE_LO,
  RENDERER,
  addSpec,
  allRules,
  at,
  cascade,
  chip,
  compositeAlpha,
  composites,
  evalColour,
  evalNumber,
  lookup,
  minRatio,
  over,
  readCss,
  regionPath,
  specificity,
  splitTop,
  token,
  tree,
  visibleEffect,
  winners,
  type Colour,
  type Combo,
  type Env,
  type Region,
  type Resolved,
  type Scope,
  type Spec,
  type State,
  type Tree,
} from './helpers/css-cascade';

const STYLES = readCss('styles.css');
const FROSTED = readCss('frosted-chrome.css');

type Palette = ThemeFamily;

/** Families whose values were recorded before this oracle covered the registry: the 26eed37 baseline, the main@6929753 fixture and the pinned lifts, collapses and debts name only these. */
const LEGACY_FAMILIES = ['default', 'catppuccin', 'rose-pine'] as const satisfies readonly ThemeFamily[];
type LegacyFamily = (typeof LEGACY_FAMILIES)[number];
const isLegacy = (c: Combo): boolean => (LEGACY_FAMILIES as readonly string[]).includes(c.palette);

/** Every registered family × theme; a family added to the registry joins every floor below. */
const COMBOS: readonly Combo[] = ALL_COMBOS;
const LEGACY_COMBOS: readonly Combo[] = COMBOS.filter(isLegacy);
/** Families added with the theme registry: no recorded baseline, so they are held to every floor with no pins. */
const NEW_COMBOS: readonly Combo[] = COMBOS.filter((c) => !isLegacy(c));

/** #38 with the Frosted terminal setting OFF and ON: chrome Subtle with terminal Off and Subtle. */
const OFF = at('subtle', 'off');
const ON = at('subtle', 'subtle');
const FROSTED_TERMINAL = TERMINAL_FROST_LEVELS.filter((l) => l !== 'off');

/** Every mac root state, labelled: chrome level × terminal level × Reduce transparency. */
const MAC_STATES: readonly (readonly [string, State])[] = [false, true].flatMap((rt) =>
  CHROME_FROST_LEVELS.flatMap((cl) =>
    TERMINAL_FROST_LEVELS.map(
      (tl) => [`chrome ${cl}, terminal ${tl}${rt ? ', Reduce transparency' : ''}`, at(cl, tl, rt)] as const,
    ),
  ),
);

const RULES = allRules();

/** Recorded at 26eed37: composite alpha and visible effect of each surface, and terminal text contrast. */
const BASELINE: Record<
  `${LegacyFamily}/${Resolved}`,
  {
    readonly chromeAlpha: number;
    readonly sheetAlpha: number;
    readonly cardAlpha: number;
    readonly chromeEffect: number;
    readonly termFgSheet: number;
    readonly termFgCard: number;
  }
> = {
  'default/dark': {
    chromeAlpha: 0.9636,
    sheetAlpha: 0.982,
    cardAlpha: 0.9966,
    chromeEffect: 9.28,
    termFgSheet: 12.73,
    termFgCard: 13.15,
  },
  'default/light': {
    chromeAlpha: 0.9798,
    sheetAlpha: 0.9902,
    cardAlpha: 0.9985,
    chromeEffect: 5.15,
    termFgSheet: 15.49,
    termFgCard: 16.03,
  },
  'catppuccin/dark': {
    chromeAlpha: 1,
    sheetAlpha: 1,
    cardAlpha: 1,
    chromeEffect: 0,
    termFgSheet: 10.26,
    termFgCard: 9.49,
  },
  'catppuccin/light': {
    chromeAlpha: 1,
    sheetAlpha: 1,
    cardAlpha: 1,
    chromeEffect: 0,
    termFgSheet: 6.27,
    termFgCard: 6.33,
  },
  'rose-pine/dark': {
    chromeAlpha: 1,
    sheetAlpha: 1,
    cardAlpha: 1,
    chromeEffect: 0,
    termFgSheet: 11.96,
    termFgCard: 12.1,
  },
  'rose-pine/light': {
    chromeAlpha: 1,
    sheetAlpha: 1,
    cardAlpha: 1,
    chromeEffect: 0,
    termFgSheet: 6.48,
    termFgCard: 6.24,
  },
};

const VISIBLE_FLOOR = 32;

type Surface = 'chrome' | 'selected-row' | 'terminal';
type Pin = readonly [Palette, Resolved, string, Surface | 'any'];

/**
 * Palette token each painted indicator comes from: the status-bar glyphs paint `--hue-*`, which resolve to a
 * palette's `--term-*` colour when it defines one, so a pin names the palette token.
 */
const SOURCE: Readonly<Record<string, string>> = {
  '--hue-yellow': '--term-yellow',
  '--hue-pink': '--term-red',
  '--hue-cyan': '--term-cyan',
};

/**
 * D13: indicator tokens already below 3:1 on the opaque baseline surfaces at 26eed37, on every surface and
 * under Reduce transparency. Only pairs that still fail on the mac stack are pinned: the selected-row
 * `--agent-blocked` extension passes there now (the opaque chip, and the D17 chrome lift in rose-pine light).
 * Each pin still fails on at least one of its surfaces at every chrome and terminal level, which the pin tests
 * re-check: the level lifts stop at each floor they need and never reach a pinned pair.
 */
const D13_DEBT: readonly Pin[] = [
  ['default', 'light', '--agent-idle', 'any'],
  ['catppuccin', 'light', '--agent-idle', 'any'],
  ['catppuccin', 'light', '--agent-busy', 'any'],
  ['catppuccin', 'light', '--term-yellow', 'any'],
  ['catppuccin', 'light', '--term-cursor', 'any'],
  ['rose-pine', 'light', '--agent-busy', 'any'],
  ['rose-pine', 'light', '--term-yellow', 'any'],
  ['rose-pine', 'light', '--term-cyan', 'any'],
];

function pinned(list: readonly Pin[], combo: Combo, surface: Surface, painted: string): boolean {
  const name = combo.palette === 'default' ? painted : (SOURCE[painted] ?? painted);
  return list.some(
    ([p, r, n, s]) =>
      p === combo.palette && r === combo.resolved && n === name && (s === 'any' || s === surface),
  );
}

function exempt(combo: Combo, surface: Surface, painted: string): boolean {
  return pinned(D13_DEBT, combo, surface, painted);
}

const CHROME_INDICATORS = [
  '--agent-idle',
  '--agent-busy',
  '--agent-blocked',
  '--accent-mark',
  '--hue-yellow',
  '--hue-pink',
  '--hue-cyan',
] as const;
/** The colour an indicator token paints: accent glyphs on the chrome read `--accent-mark`, which falls back to `--accent` (D18). */
function indicator(t: Tree, name: string): Colour {
  return evalColour(name === '--accent-mark' ? 'var(--accent-mark, var(--accent))' : `var(${name})`, t.scope);
}

const ROW_DOTS = ['--agent-idle', '--agent-busy', '--agent-blocked'] as const;
const TAB_INDICATORS = ['--agent-idle', '--agent-busy', '--agent-blocked', '--accent-mark'] as const;

const GIT_HUES = { M: 'amber', A: 'emerald', D: 'rose', '?': 'sky' } as const;
type GitLetter = keyof typeof GIT_HUES;
const GIT_LETTERS = Object.keys(GIT_HUES) as GitLetter[];
const GIT_TOKEN = /var\((--git-[\w-]+),(#[0-9a-f]{6})\)/;

/** The colour a git status class paints: `var(--git-*, #hex)` when it reads a lifted token, else its bare Tailwind -400 hue. */
function gitLetterExpr(status: GitLetter): string {
  const m = GIT_TOKEN.exec(gitStatusTextClass(status));
  return m ? `var(${m[1]}, ${m[2]})` : tailwindColors[GIT_HUES[status]][400];
}

/** Chrome text labels and the backdrops they sit on: the badge label on its fill, the branch name and git letters on the chrome. */
function chromeLabels(t: Tree): [string, Colour, Colour[]][] {
  return [
    [
      'Tasks badge (--hue-orange-soft-text on --hue-orange-soft)',
      token(t, '--hue-orange-soft-text'),
      chip(t, '--hue-orange-soft'),
    ],
    ...GIT_LETTERS.map((s): [string, Colour, Colour[]] => [
      `Git panel status letter ${s}`,
      evalColour(gitLetterExpr(s), t.scope),
      composites(t),
    ]),
  ];
}

const baseKey = (c: Combo): `${Palette}/${Resolved}` => `${c.palette}/${c.resolved}`;
const legacyKey = (c: Combo): `${LegacyFamily}/${Resolved}` => baseKey(c) as `${LegacyFamily}/${Resolved}`;

interface Fixture {
  readonly commit: string;
  readonly exprs: readonly string[];
  readonly values: readonly string[];
  readonly entries: Readonly<Record<string, readonly number[]>>;
}

/** Every token, composite alpha and envelope-end composite the engine resolved at main@6929753, per combo × #38 state × region. */
const FIXTURE = JSON.parse(
  readFileSync(resolve(__dirname, 'fixtures/frost-6929753.json'), 'utf8'),
) as Fixture;
type RecordedState = 'off' | 'on' | 'off-rt' | 'on-rt';
const RECORDED_REGIONS = [
  ['chrome', 'shell'],
  ['sheet', 'shell'],
  ['sheet', 'other'],
  ['card', 'shell'],
  ['chat', 'shell'],
  ['modal', 'shell'],
  ['overlay', 'shell'],
] as const satisfies readonly (readonly [Region, SheetContent])[];

const fixed = (x: Colour): string => [...x.c, x.a].map((v) => v.toFixed(6)).join(' ');

/** One recorded expression resolved the way the fixture recorder resolved it: a colour, else a number, else unresolved. */
function resolvedValue(t: Tree, cs: readonly Colour[], expr: string): string | null {
  if (expr === '@alpha') return compositeAlpha(t).toFixed(6);
  if (expr === '@black') return fixed(cs[0] as Colour);
  if (expr === '@white') return fixed(cs[cs.length - 1] as Colour);
  try {
    return fixed(evalColour(expr, t.scope));
  } catch {
    try {
      return evalNumber(expr, t.scope).toFixed(6);
    } catch {
      return null;
    }
  }
}

/** The region's value for every recorded expression, keyed by expression. */
function snapshot(t: Tree): Map<string, string | null> {
  const cs = composites(t);
  return new Map(FIXTURE.exprs.map((e) => [e, resolvedValue(t, cs, e)]));
}

/**
 * The main@6929753 recorder had no `color-mix(in srgb, …)` support, so it recorded `--pane-ring` as unresolved.
 * The shared engine resolves it now; an unresolved recording of such an expression is compared as "whatever the
 * engine resolves", which the srgb-mix unit of the accent oracle covers instead.
 */
const UNRESOLVED_AT_RECORDING: ReadonlySet<string> = new Set(['var(--pane-ring)']);

function recordedValue(then: readonly number[], i: number, expr: string): string | null | undefined {
  const was = (then[i] ?? -1) < 0 ? null : (FIXTURE.values[then[i] as number] ?? null);
  return was === null && UNRESOLVED_AT_RECORDING.has(expr) ? undefined : was;
}

/** Expressions whose value in `state` differs from the main@6929753 recording of `recorded`, as `region expr: now != then`. */
function fixtureMismatches(c: Combo, recorded: RecordedState, state: State): string[] {
  return RECORDED_REGIONS.flatMap(([region, content]) => {
    const key = `${c.label}|${recorded}|${region}|${content}`;
    const then = FIXTURE.entries[key];
    if (!then) return [`${key} not recorded`];
    const now = snapshot(tree(c, state, region, content));
    return FIXTURE.exprs.flatMap((e, i) => {
      const was = recordedValue(then, i, e);
      return was === undefined || now.get(e) === was ? [] : [`${region}/${content} ${e}: ${now.get(e)} != ${was}`];
    });
  });
}

/** One floor check: what is measured, the measured value, and the floor it must reach. */
type Check = readonly [string, number, number];

function failing(checks: readonly Check[]): string[] {
  return checks
    .filter(([, value, floor]) => !(value >= floor))
    .map(([label, value, floor]) => `${label}: ${value.toFixed(3)} < ${floor}`);
}

const STEP = 8;
const EPS = 1e-9;
/** The styles.css keyboard focus outline colour. */
const FOCUS_OUTLINE_BASE = 'color-mix(in oklab, var(--accent) 70%, transparent)';

type PaintKind = 'text' | 'graphic';

/** One coloured text or indicator painted on mac chrome: its colour, the fills between it and the chrome (each alternative a bottom-up stack; none means bare chrome) and any element opacity it is drawn through. */
interface ChromePaint {
  readonly element: string;
  readonly src: string;
  readonly classes: readonly string[];
  readonly fg: string;
  readonly kind: PaintKind;
  readonly on?: readonly (readonly string[])[];
  readonly opacity?: number;
}

const BARE: readonly string[] = [];
const HOVER_ROW = ['var(--surface-hover)'];
const SELECTED_ROW = ['var(--accent-soft)'];
const RAISED = ['var(--panel-strong)'];
const INSET = ['var(--panel)'];
const FIELD = ['var(--surface-field)'];
const AHEAD_CHIP = ['var(--git-ahead-chip, rgb(52 211 153 / 0.1))'];
const BEHIND_CHIP = ['var(--git-behind-chip, rgb(251 113 133 / 0.1))'];
const ADDED_LINE = ['var(--panel)', 'rgb(16 185 129 / 0.05)'];
const DELETED_LINE = ['var(--panel)', 'rgb(244 63 94 / 0.05)'];

function paint(
  kind: PaintKind,
  src: string,
  element: string,
  fg: string,
  classes: readonly string[],
  on?: readonly (readonly string[])[],
  opacity?: number,
): ChromePaint {
  return { kind, src, element, fg, classes, on, opacity };
}

const CLAUDE_DOTS = ['--agent-idle', '--agent-busy', '--agent-blocked'] as const;

/**
 * D17: every coloured text and non-text indicator rendered under `[data-chrome-root]` outside the sheet and
 * the chat column, with the classes that paint it, so the source scan below can prove nothing is left out.
 */
const CHROME_PAINT: readonly ChromePaint[] = [
  paint('graphic', 'ActivityBar.tsx', 'activity-bar icon', 'var(--text-muted)', [
    'text-[--text-muted]',
  ]),
  paint(
    'graphic',
    'ActivityBar.tsx',
    'activity-bar icon, hovered',
    'var(--text)',
    ['hover:text-[--text]', 'hover:bg-[--surface-hover]'],
    [HOVER_ROW],
  ),
  paint(
    'graphic',
    'ActivityBar.tsx',
    'activity-bar icon, active',
    'var(--accent-soft-text)',
    ['bg-[--accent-soft]', 'text-[--accent-soft-text]'],
    [SELECTED_ROW],
  ),
  paint(
    'text',
    'ActivityBar.tsx',
    'activity-bar Git/Chat badge',
    'var(--badge-accent-text)',
    ['text-[--badge-accent-text]'],
    [SELECTED_ROW],
  ),
  paint(
    'text',
    'ActivityBar.tsx',
    'activity-bar Tasks badge',
    'var(--hue-orange-soft-text)',
    ['bg-[--hue-orange-soft]', 'text-[--hue-orange-soft-text]'],
    [['var(--hue-orange-soft)']],
  ),
  ...CLAUDE_DOTS.map((d) =>
    paint(
      'graphic',
      'StatusDot.tsx',
      `Claude status dot ${d} (sidebar rows and headers, popout title)`,
      `var(${d})`,
      [],
      [BARE, HOVER_ROW, SELECTED_ROW],
    ),
  ),
  ...ROOT_HUE_TOKENS.map((h) =>
    paint('graphic', 'RootFolderGlyph.tsx', `root folder glyph ${h}`, rootHueColour(h), []),
  ),
  paint('text', 'Sidebar.tsx', 'section title', 'var(--text)', ['text-[--text]']),
  paint('text', 'Sidebar.tsx', 'section title, muted', 'var(--text-muted)', [
    'text-[--text-muted]',
  ]),
  paint(
    'text',
    'Sidebar.tsx',
    'project row name',
    'var(--text)',
    ['bg-[--accent-soft]', 'hover:bg-[--surface-hover]'],
    [BARE, HOVER_ROW, SELECTED_ROW],
  ),
  paint(
    'graphic',
    'Sidebar.tsx',
    'selected project placeholder dot',
    'var(--accent-mark, var(--accent))',
    ['bg-[color:var(--accent-mark,var(--accent))]'],
    [SELECTED_ROW],
  ),
  paint(
    'graphic',
    'Sidebar.tsx',
    'project row focus ring',
    'var(--accent-mark, var(--accent))',
    ['focus-visible:ring-[color:var(--accent-mark,var(--accent))]'],
    [BARE, HOVER_ROW, SELECTED_ROW],
  ),
  paint(
    'graphic',
    'Sidebar.tsx',
    'unload button icon',
    'var(--text-muted)',
    [],
    [HOVER_ROW, SELECTED_ROW],
  ),
  paint(
    'graphic',
    'Sidebar.tsx',
    'unload button icon, hovered',
    'var(--danger)',
    ['hover:text-[--danger]'],
    [HOVER_ROW, [...SELECTED_ROW, ...HOVER_ROW]],
  ),
  paint('text', 'Sidebar.tsx', 'root folder name, hovered', 'var(--text)', ['hover:text-[--text]']),
  paint(
    'text',
    'Sidebar.tsx',
    'root folder project count (opacity-70)',
    'var(--text-muted)',
    ['opacity-70'],
    [BARE],
    0.7,
  ),
  paint(
    'graphic',
    'SidebarHeader.tsx',
    'add button and filter icon',
    'var(--text-muted)',
    ['bg-[--surface-field]', 'text-[--text-muted]'],
    [FIELD],
  ),
  paint(
    'graphic',
    'SidebarHeader.tsx',
    'add button icon, hovered',
    'var(--text)',
    ['hover:text-[--text]', 'hover:bg-[--surface-active]'],
    [['var(--surface-active)']],
  ),
  paint(
    'text',
    'SidebarHeader.tsx',
    'filter input text',
    'var(--text)',
    ['text-[--text]'],
    [FIELD],
  ),
  paint(
    'text',
    'SidebarHeader.tsx',
    'filter placeholder',
    'var(--text-muted)',
    ['placeholder:text-[--text-muted]'],
    [FIELD],
  ),
  paint('text', 'GitPanel.tsx', 'Git panel branch, paths, Pull and Push', 'var(--text)', [
    'hover:text-[--text]',
  ]),
  paint('text', 'GitPanel.tsx', 'Git panel muted text and icons', 'var(--text-muted)', [
    'text-[--text-muted]',
  ]),
  paint(
    'text',
    'GitPanel.tsx',
    'Git panel hovered action',
    'var(--text)',
    ['hover:bg-[--panel]', 'hover:bg-[--panel-strong]'],
    [INSET, RAISED],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'Git panel ahead count',
    'var(--git-added, #34d399)',
    [
      'text-[color:var(--git-added,#34d399)]',
      'bg-[color:var(--git-ahead-chip,rgb(52_211_153/0.1))]',
    ],
    [AHEAD_CHIP],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'Git panel behind count',
    'var(--git-deleted, #fb7185)',
    [
      'text-[color:var(--git-deleted,#fb7185)]',
      'bg-[color:var(--git-behind-chip,rgb(251_113_133/0.1))]',
    ],
    [BEHIND_CHIP],
  ),
  paint('text', 'GitPanel.tsx', 'Git panel error', 'var(--danger)', ['text-[--danger]']),
  paint(
    'text',
    'GitPanel.tsx',
    'Git panel Stage all / Unstage all',
    'var(--accent-label, var(--accent))',
    ['text-[color:var(--accent-label,var(--accent))]'],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'Git panel section count (opacity-60)',
    'var(--text-muted)',
    ['opacity-60'],
    [BARE],
    0.6,
  ),
  ...GIT_LETTERS.map((s) =>
    paint('text', 'git-status-style.ts', `Git panel status letter ${s}`, gitLetterExpr(s), []),
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'inline diff context and loading text',
    'var(--text-muted)',
    ['bg-[--panel]'],
    [INSET],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'inline diff hunk header',
    'var(--git-untracked, #38bdf8)',
    ['text-[color:var(--git-untracked,#38bdf8)]'],
    [INSET],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'inline diff added line',
    'var(--git-added, #34d399)',
    ['bg-emerald-500/5'],
    [ADDED_LINE],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'inline diff deleted line',
    'var(--git-deleted, #fb7185)',
    ['bg-rose-500/5'],
    [DELETED_LINE],
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'inline diff file header (opacity-60)',
    'var(--text-muted)',
    [],
    [INSET],
    0.6,
  ),
  paint(
    'text',
    'GitPanel.tsx',
    'commit message text',
    'var(--text)',
    ['bg-[--panel-strong]'],
    [RAISED],
  ),
  paint('text', 'GitPanel.tsx', 'commit message placeholder', 'var(--text-muted)', [], [RAISED]),
  paint(
    'text',
    'TasksPanel.tsx',
    'Tasks title, names and filter text',
    'var(--text)',
    ['text-[--text]', 'hover:text-[--text]', 'bg-[--panel-strong]', 'hover:bg-[--panel-strong]'],
    [BARE, RAISED],
  ),
  paint(
    'text',
    'TasksPanel.tsx',
    'Tasks counts, descriptions, placeholder and icons',
    'var(--text-muted)',
    ['text-[--text-muted]'],
    [BARE, RAISED],
  ),
  paint(
    'graphic',
    'TasksPanel.tsx',
    'Tasks run glyph',
    'var(--accent-mark, var(--accent))',
    ['text-[color:var(--accent-mark,var(--accent))]'],
    [BARE, RAISED],
  ),
  paint('text', 'StatusBar.tsx', 'status-bar text', 'var(--text-muted)', ['text-[--text-muted]']),
  paint(
    'text',
    'StatusBar.tsx',
    'status-bar branch and hovered shells chip',
    'var(--text)',
    ['text-[--text]', 'hover:text-[--text]', 'hover:bg-[--surface-hover]'],
    [BARE, HOVER_ROW],
  ),
  paint('graphic', 'StatusBar.tsx', 'status-bar project dot', 'var(--accent-mark, var(--accent))', [
    'bg-[color:var(--accent-mark,var(--accent))]',
  ]),
  paint('graphic', 'StatusBar.tsx', 'status-bar dirty dot', 'var(--hue-yellow)', []),
  paint('text', 'StatusBar.tsx', 'status-bar branch icon and behind count', 'var(--hue-pink)', [
    'text-[--hue-pink]',
  ]),
  paint('text', 'StatusBar.tsx', 'status-bar ahead count', 'var(--hue-cyan)', [
    'text-[--hue-cyan]',
  ]),
  paint('text', 'StatusBar.tsx', 'shells chip, hanging', 'var(--danger)', ['text-[--danger]']),
  paint('text', 'StatusBar.tsx', 'shells chip, hot', 'var(--hue-yellow)', ['text-[--hue-yellow]']),
  paint(
    'text',
    'StatusBar.tsx',
    'port chip',
    'var(--accent-soft-text)',
    ['bg-[--accent-soft]', 'text-[--accent-soft-text]'],
    [SELECTED_ROW],
  ),
  paint(
    'text',
    'StatusBar.tsx',
    'shells CPU, ports label and palette hint (opacity-70)',
    'var(--text-muted)',
    ['opacity-70'],
    [BARE],
    0.7,
  ),
  paint(
    'text',
    'StatusBar.tsx',
    'palette hint key (kbd, opacity-70)',
    'var(--text-muted)',
    [],
    [INSET],
    0.7,
  ),
  paint(
    'text',
    'StatusBar.tsx',
    'app version (opacity-80 inside opacity-70)',
    'var(--text-muted)',
    ['opacity-80'],
    [BARE],
    0.56,
  ),
  paint('text', 'App.tsx#popout', 'popout project name', 'var(--text)', ['text-[--text]']),
  paint('text', 'App.tsx#popout', 'popout shell label and idle switcher tab', 'var(--text-muted)', [
    'text-[--text-muted]',
  ]),
  paint(
    'text',
    'App.tsx#popout',
    'popout switcher tab, hovered',
    'var(--text)',
    ['hover:text-[--text]', 'hover:bg-[--surface-hover]'],
    [HOVER_ROW],
  ),
  paint(
    'text',
    'App.tsx#popout',
    'popout switcher tab, active',
    'var(--accent-soft-text)',
    ['bg-[--accent-soft]', 'text-[--accent-soft-text]'],
    [SELECTED_ROW],
  ),
  paint(
    'text',
    'App.tsx#popout',
    'popout app name (opacity-60)',
    'var(--text-muted)',
    ['opacity-60'],
    [BARE],
    0.6,
  ),
];

/** The keyboard focus outline from styles.css, as the mac chrome paints it; off mac and in the working area it is the styles.css colour. */
const FOCUS_OUTLINE: ChromePaint = paint(
  'graphic',
  'styles.css',
  'keyboard focus outline',
  `var(--focus-outline, ${FOCUS_OUTLINE_BASE})`,
  [],
  [BARE, HOVER_ROW, SELECTED_ROW],
);

/** D13 (D17 extension): chrome paint no token lift can bring to its floor, each with the reason. */
const OPACITY_REASON =
  'dimmed by element opacity: through it the shared chrome --text-muted would have to move to or past --text (or reach the pole and still fail), so only a component change can fix it';
const D17_PINS: Readonly<Record<string, string>> = {
  'root folder project count (opacity-70)': OPACITY_REASON,
  'Git panel section count (opacity-60)': OPACITY_REASON,
  'inline diff file header (opacity-60)': OPACITY_REASON,
  'shells CPU, ports label and palette hint (opacity-70)': OPACITY_REASON,
  'palette hint key (kbd, opacity-70)': OPACITY_REASON,
  'app version (opacity-80 inside opacity-70)': OPACITY_REASON,
  'popout app name (opacity-60)': OPACITY_REASON,
};

const COMPONENTS = resolve(__dirname, '../../../src/renderer/components');
const APP = readFileSync(resolve(__dirname, '../../../src/renderer/App.tsx'), 'utf8');

function between(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`anchor not found: ${from} … ${to}`);
  return src.slice(start, end);
}

/** The chrome markup of each source: whole component files, the popout slice of App.tsx, and StatusBar without its popover. */
function chromeSource(src: string): string {
  if (src === 'App.tsx#popout')
    return between(
      APP,
      'data-chrome-root>\n      <div className="drag h-11 flex items-center gap-2',
      'data-sheet-content={popoutSheetContent}',
    );
  const text = readFileSync(resolve(COMPONENTS, src), 'utf8');
  return src === 'StatusBar.tsx'
    ? text.replace(between(text, '{open && (', '</div>\n      )}\n    </div>\n  );'), '')
    : text;
}

const COLOUR_CLASS =
  /(?<![\w-])(?:[a-z-]+:)*(?:(?:text|bg|ring|fill|stroke|border|divide|outline)-(?:\[(?!\d)[^\]\s]+\]|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black|transparent|current)(?:-\d+)?)(?:\/\d+)?|opacity-\d+)/g;

function colourClasses(markup: string): string[] {
  return [...new Set(markup.match(COLOUR_CLASS) ?? [])].sort();
}

function stack(t: Tree, fills: readonly string[]): Colour[] {
  return composites(t).map((c) => fills.reduce((acc, f) => over(evalColour(f, t.scope), acc), c));
}

function blend(a: Colour, b: Colour, opacity: number): Colour {
  return {
    c: a.c.map((v, i) => v * opacity + (b.c[i] ?? 0) * (1 - opacity)) as unknown as Colour['c'],
    a: 1,
  };
}

/** Worst contrast of `p` across the envelope and every backdrop it sits on, drawn through its opacity. */
function paintMin(t: Tree, p: ChromePaint): number {
  const fg = evalColour(p.fg, t.scope);
  const o = p.opacity ?? 1;
  const material = composites(t);
  return Math.min(
    ...(p.on ?? [BARE]).flatMap((fills) =>
      stack(t, fills).map((under, i) => {
        const behind = material[i] as Colour;
        return ratio(blend(over(fg, under), behind, o), blend(under, behind, o));
      }),
    ),
  );
}


const floorOf = (p: ChromePaint): number => (p.kind === 'text' ? CONTRAST_TEXT : CONTRAST_GRAPHIC);

/** Every #38 chrome floor in `state`: surface text, chips, rows, indicators, labels, the full D17 inventory and the focus outline. */
function chromeChecks(c: Combo, state: State): Check[] {
  const t = tree(c, state, 'chrome');
  const env = composites(t);
  const checks: Check[] = [
    ['--text on chrome', minRatio(token(t, '--text'), env), CONTRAST_TEXT],
    ['--text-muted on chrome', minRatio(token(t, '--text-muted'), env), CONTRAST_TEXT],
    ['active chip label', minRatio(token(t, '--accent-soft-text'), chip(t, '--accent-soft')), CONTRAST_TEXT],
    ['--text on --accent-soft row', minRatio(token(t, '--text'), chip(t, '--accent-soft')), CONTRAST_TEXT],
    ['--text on --surface-hover row', minRatio(token(t, '--text'), chip(t, '--surface-hover')), CONTRAST_TEXT],
  ];
  if (!state.reduceTransparency) checks.push(['visible effect', visibleEffect(t), VISIBLE_FLOOR]);
  for (const name of CHROME_INDICATORS)
    if (!exempt(c, 'chrome', name))
      checks.push([`${name} on chrome`, minRatio(indicator(t, name), env), CONTRAST_GRAPHIC]);
  for (const name of ROW_DOTS)
    if (!exempt(c, 'selected-row', name))
      checks.push([`${name} on the selected row`, minRatio(token(t, name), chip(t, '--accent-soft')), CONTRAST_GRAPHIC]);
  for (const [label, fg, under] of chromeLabels(t)) checks.push([label, minRatio(fg, under), CONTRAST_TEXT]);
  for (const p of CHROME_PAINT)
    if (!(p.element in D17_PINS)) checks.push([p.element, paintMin(t, p), floorOf(p)]);
  const outline = paintMin(t, FOCUS_OUTLINE);
  checks.push(['focus outline vs 26eed37', outline, paintMin(tree(c, BASE, 'chrome'), FOCUS_OUTLINE)]);
  if (lookup('--focus-outline', t.scope) && token(t, '--focus-outline').a === 1)
    checks.push(['lifted focus outline', outline, CONTRAST_GRAPHIC]);
  return checks;
}

/** Every #38 terminal floor (AC9, AC11) on the sheet and split card in `state`: terminal frosted, or terminal Off under Reduce transparency (no visible-effect rows there). */
function terminalChecks(c: Combo, state: State): Check[] {
  const sheet = tree(c, state, 'sheet', 'shell');
  const card = tree(c, state, 'card', 'shell');
  const checks: Check[] = [
    ['--term-fg on sheet', minRatio(token(sheet, '--term-fg'), composites(sheet)), CONTRAST_TEXT],
    ['--term-fg on card', minRatio(token(card, '--term-fg'), composites(card)), CONTRAST_TEXT],
    ['--text on sheet', minRatio(token(sheet, '--text'), composites(sheet)), CONTRAST_TEXT],
    ['--text-muted on sheet', minRatio(token(sheet, '--text-muted'), composites(sheet)), CONTRAST_TEXT],
    ['--text-muted on card', minRatio(token(card, '--text-muted'), composites(card)), CONTRAST_TEXT],
    ['--text on the active shell tab', minRatio(token(sheet, '--text'), chip(sheet, '--surface-active')), CONTRAST_TEXT],
  ];
  if (!state.reduceTransparency)
    checks.push(['sheet visible effect', visibleEffect(sheet), VISIBLE_FLOOR], ['card visible effect', visibleEffect(card), VISIBLE_FLOOR]);
  if (!exempt(c, 'terminal', '--term-cursor'))
    checks.push(
      ['cursor on sheet', minRatio(token(sheet, '--term-cursor'), composites(sheet)), CONTRAST_GRAPHIC],
      ['cursor on card', minRatio(token(card, '--term-cursor'), composites(card)), CONTRAST_GRAPHIC],
    );
  for (const name of TAB_INDICATORS)
    if (!exempt(c, 'terminal', name))
      checks.push([`tab-strip ${name}`, minRatio(indicator(sheet, name), composites(sheet)), CONTRAST_GRAPHIC]);
  return checks;
}

const BASE_TERM_FG = (c: Combo, region: 'sheet' | 'card'): number => {
  const t = tree(c, BASE, region);
  return minRatio(token(t, '--term-fg'), composites(t));
};

describe('baseline at 26eed37 (engine without the mac attribute equals the recorded literals)', () => {
  it.each(LEGACY_COMBOS)('$label', (c) => {
    const b = BASELINE[legacyKey(c)];
    expect(compositeAlpha(tree(c, BASE, 'chrome'))).toBeCloseTo(b.chromeAlpha, 3);
    expect(compositeAlpha(tree(c, BASE, 'sheet'))).toBeCloseTo(b.sheetAlpha, 3);
    expect(compositeAlpha(tree(c, BASE, 'card'))).toBeCloseTo(b.cardAlpha, 3);
    expect(visibleEffect(tree(c, BASE, 'chrome'))).toBeCloseTo(b.chromeEffect, 1);
    expect(BASE_TERM_FG(c, 'sheet')).toBeCloseTo(b.termFgSheet, 1);
    expect(BASE_TERM_FG(c, 'card')).toBeCloseTo(b.termFgCard, 1);
  });

  it('the envelope is the full black-to-white range for both themes (AC19: the inactive material lies inside it)', () => {
    expect(REFERENCE_MATERIALS.dark).toEqual(['#000000', '#ffffff']);
    expect(REFERENCE_MATERIALS.light).toEqual(['#000000', '#ffffff']);
    expect(ENVELOPE[0]?.c).toEqual(hex(ENVELOPE_LO));
    expect(ENVELOPE[ENVELOPE.length - 1]?.c).toEqual(hex(ENVELOPE_HI));
  });
});

describe('Subtle equals main@6929753 (glass-settings AC10)', () => {
  it('the fixture was recorded from main@6929753 for every combination, #38 state and region', () => {
    expect(FIXTURE.commit).toBe('6929753');
    expect(Object.keys(FIXTURE.entries)).toHaveLength(LEGACY_COMBOS.length * 4 * RECORDED_REGIONS.length);
    expect(FIXTURE.exprs.length).toBeGreaterThan(100);
  });

  describe.each(LEGACY_COMBOS)('$label', (c) => {
    it.each([
      ['chrome Subtle, terminal Off equals #38 setting OFF', 'off', OFF],
      ['chrome Subtle, terminal Subtle equals #38 setting ON', 'on', ON],
      ['under Reduce transparency, terminal Off equals #38 OFF', 'off-rt', at('subtle', 'off', true)],
      ['under Reduce transparency, terminal Subtle equals #38 ON', 'on-rt', at('subtle', 'subtle', true)],
    ] as const)('%s', (_, recorded, state) => {
      expect(fixtureMismatches(c, recorded, state)).toEqual([]);
    });
  });
});

describe.each(COMBOS)('$label Frosted chrome OFF and non-mac render pre-#38 (glass-settings AC7, AC25)', (c) => {
  const stylesOnly = RULES.filter((r) => r.file === 'styles.css' || (r.file.startsWith('themes/') && !r.selectors.some((sel) => sel.includes(FROST_ATTR.platform) || sel.includes(FROST_ATTR.transparentWindow))));
  it.each([false, true])('with Reduce transparency %s, at every stored level, every region matches styles.css alone', (rt) => {
    const env: Env = { light: c.theme === 'system-light', reduceTransparency: rt };
    const drift: string[] = [];
    for (const cl of CHROME_FROST_LEVELS)
      for (const tl of TERMINAL_FROST_LEVELS)
        for (const region of ['chrome', 'sheet', 'card', 'chat', 'modal', 'overlay'] as const) {
            const state: State = { platform: null, transparentWindow: false, chromeLevel: cl, terminalLevel: tl, reduceTransparency: rt };
            const path = regionPath(c, state, region, 'shell');
            path.forEach((_, i) => {
              const got = JSON.stringify([...cascade(RULES, path.slice(0, i + 1), env)]);
              const want = JSON.stringify([...cascade(stylesOnly, path.slice(0, i + 1), env)]);
              if (got !== want) drift.push(`${cl}/${tl} ${region}[${i}]`);
            });
          }
    expect(drift).toEqual([]);
  });

  it('every inventoried chrome paint and the focus outline resolve to BASE at every stored level', () => {
    const base = tree(c, BASE, 'chrome');
    for (const cl of CHROME_FROST_LEVELS)
      for (const tl of TERMINAL_FROST_LEVELS) {
        const t = tree(c, { ...BASE, chromeLevel: cl, terminalLevel: tl }, 'chrome');
        for (const p of [...CHROME_PAINT, FOCUS_OUTLINE])
          expect(evalColour(p.fg, t.scope), `${cl}/${tl} ${p.element}`).toEqual(evalColour(p.fg, base.scope));
      }
  });
});

/** Every region the engine models, with the sheet content it is checked under. */
const ALL_REGIONS = [
  ...RECORDED_REGIONS,
  ['sheet-popover', 'shell'],
] as const satisfies readonly (readonly [Region, SheetContent])[];

describe.each(COMBOS)('$label Linux shares the macOS cascade (linux-wayland-frosted-glass AC9, AC10)', (c) => {
  it.each(MAC_STATES)('%s: every element of every region cascades and resolves as on macOS', (_, mac) => {
    const linux: State = { ...mac, platform: 'linux', transparentWindow: true };
    const env: Env = { light: c.theme === 'system-light', reduceTransparency: mac.reduceTransparency };
    const drift: string[] = [];
    for (const [region, content] of ALL_REGIONS) {
      const macPath = regionPath(c, mac, region, content);
      const linuxPath = regionPath(c, linux, region, content);
      macPath.forEach((_, i) => {
        const want = JSON.stringify([...cascade(RULES, macPath.slice(0, i + 1), env)]);
        const got = JSON.stringify([...cascade(RULES, linuxPath.slice(0, i + 1), env)]);
        if (got !== want) drift.push(`${region}/${content}[${i}] cascade`);
      });
      const want = snapshot(tree(c, mac, region, content));
      const got = snapshot(tree(c, linux, region, content));
      for (const [expr, value] of want)
        if (got.get(expr) !== value) drift.push(`${region}/${content} ${expr}: ${got.get(expr)} != ${value}`);
    }
    expect(drift).toEqual([]);
  });

  it('a Linux root is frosted: its chrome is more translucent than the pre-#38 BASE', () => {
    const linux = tree(c, at('subtle', 'off', false, 'linux'), 'chrome');
    expect(compositeAlpha(linux)).toBeLessThan(compositeAlpha(tree(c, BASE, 'chrome')));
  });
});

describe.each(COMBOS)('$label Linux with Frosted chrome off paints as the opaque window did (linux-wayland-frosted-glass AC7)', (c) => {
  it.each([false, true])('with Reduce transparency %s, at every stored level, only html changes and every region is opaque and equals the old window over black', (rt) => {
    const env: Env = { light: c.theme === 'system-light', reduceTransparency: rt };
    const drift: string[] = [];
    for (const cl of CHROME_FROST_LEVELS)
      for (const tl of TERMINAL_FROST_LEVELS)
        for (const [region, content] of ALL_REGIONS) {
          const old: State = { ...BASE, reduceTransparency: rt };
          const off: State = { ...old, transparentWindow: true, chromeLevel: cl, terminalLevel: tl };
          const label = `${cl}/${tl} ${region}/${content}`;
          const oldPath = regionPath(c, old, region, content);
          const offPath = regionPath(c, off, region, content);
          oldPath.forEach((_, i) => {
            const want = cascade(RULES, oldPath.slice(0, i + 1), env);
            const got = cascade(RULES, offPath.slice(0, i + 1), env);
            if (i === 0) for (const m of [want, got]) m.delete('background');
            if (JSON.stringify([...got]) !== JSON.stringify([...want])) drift.push(`${label}[${i}] cascade`);
          });
          const now = tree(c, off, region, content);
          const black = fixed(composites(tree(c, old, region, content))[0] as Colour);
          if (Math.abs(compositeAlpha(now) - 1) > EPS) drift.push(`${label} alpha ${compositeAlpha(now)}`);
          composites(now).forEach((x, i) => {
            if (fixed(x) !== black) drift.push(`${label} material ${i}: ${fixed(x)} != ${black}`);
          });
        }
    expect(drift).toEqual([]);
  });
});

describe.each(COMBOS)('$label chrome frost levels (glass-settings AC11)', (c) => {
  const alpha = (cl: ChromeFrostLevel): number => compositeAlpha(tree(c, at(cl, 'off'), 'chrome'));

  it(`chrome alpha strictly decreases Subtle > Medium > Strong, each step at least ${STEP}/255 of visible effect`, () => {
    expect((alpha('subtle') - alpha('medium')) * 255).toBeGreaterThanOrEqual(STEP - EPS);
    expect((alpha('medium') - alpha('strong')) * 255).toBeGreaterThanOrEqual(STEP - EPS);
  });

  it.each(CHROME_FROST_LEVELS)('chrome %s is below the 26eed37 baseline (#38 AC1)', (cl) => {
    expect(alpha(cl)).toBeLessThan(compositeAlpha(tree(c, BASE, 'chrome')));
  });
});

describe.each(COMBOS)('$label every chrome floor at every level (glass-settings AC12, D17)', (c) => {
  it.each(MAC_STATES)('%s', (_, state) => {
    expect(failing(chromeChecks(c, state))).toEqual([]);
  });
});

/** D8, D20 (clarified): adjacent terminal levels collapsed to one total at chrome Subtle, sheet and split card alike. */
const COLLAPSES: readonly string[] = [
  'default/dark subtle=medium',
  'default/dark medium=strong',
  'default/light subtle=medium',
  'default/light medium=strong',
  'catppuccin/dark medium=strong',
  'catppuccin/light subtle=medium',
  'catppuccin/light medium=strong',
  'rose-pine/dark medium=strong',
  'rose-pine/light subtle=medium',
  'rose-pine/light medium=strong',
];

describe.each(COMBOS)('$label terminal frost levels (glass-settings AC14 to AC16, D8, D16, D20)', (c) => {
  const total = (cl: ChromeFrostLevel, tl: TerminalFrostLevel, region: 'sheet' | 'card'): number =>
    compositeAlpha(tree(c, at(cl, tl), region, 'shell'));

  describe.each(CHROME_FROST_LEVELS)('chrome %s', (cl) => {
    const chromeAlpha = compositeAlpha(tree(c, at(cl, 'off'), 'chrome'));

    it.each(['sheet', 'card'] as const)('terminal Off composites the %s to alpha 1 over the chrome (AC14)', (region) => {
      expect(total(cl, 'off', region)).toBeCloseTo(1, 9);
    });

    it.each(['sheet', 'card'] as const)('terminal Off keeps --term-fg on the %s at least at its 26eed37 contrast (#38 AC5)', (region) => {
      const t = tree(c, at(cl, 'off'), region);
      expect(minRatio(token(t, '--term-fg'), composites(t))).toBeGreaterThanOrEqual(BASE_TERM_FG(c, region));
    });

    it.each(['sheet', 'card'] as const)(
      `the %s total is Off > Subtle >= Medium >= Strong >= the chrome alpha, adjacent levels ${STEP}/255 apart or a pinned collapse`,
      (region) => {
        const totals = TERMINAL_FROST_LEVELS.map((tl) => total(cl, tl, region));
        expect(totals[0]).toBeGreaterThan((totals[1] as number) + EPS);
        const collapsed: string[] = [];
        const tooClose: string[] = [];
        for (let i = 1; i < 3; i++) {
          const gap = ((totals[i] as number) - (totals[i + 1] as number)) * 255;
          const pair = `${baseKey(c)} ${TERMINAL_FROST_LEVELS[i]}=${TERMINAL_FROST_LEVELS[i + 1]}`;
          if (Math.abs(gap) < EPS) collapsed.push(pair);
          else if (gap < STEP - EPS) tooClose.push(`${pair}: ${gap.toFixed(2)}/255`);
        }
        for (const t of totals) expect(t).toBeGreaterThanOrEqual(chromeAlpha - EPS);
        expect(tooClose).toEqual([]);
        if (isLegacy(c)) {
          const pinned = cl === 'subtle' ? COLLAPSES.filter((p) => p.startsWith(`${baseKey(c)} `)) : [];
          expect(collapsed).toEqual(pinned);
        }
      },
    );

    it.each(FROSTED_TERMINAL.flatMap((tl) => [false, true].map((rt) => [tl, rt] as const)))(
      'terminal %s (Reduce transparency %s) meets every #38 terminal floor on the sheet and card (AC15, AC9, AC11)',
      (tl, rt) => {
        expect(failing(terminalChecks(c, at(cl, tl, rt)))).toEqual([]);
      },
    );

    it('terminal Off under Reduce transparency meets every #38 terminal floor on the solid sheet and card that the off-mac palette meets, and never measures below it (#38 AC10)', () => {
      const rows = terminalChecks(c, at(cl, 'off', true));
      const offMac = terminalChecks(c, { ...BASE, reduceTransparency: true });
      const label = (f: string): string => f.slice(0, f.indexOf(':'));
      expect(failing(rows).map(label)).toEqual(failing(offMac).map(label));
      for (const [name, value, floor] of rows) {
        const before = offMac.find(([n]) => n === name)?.[1] as number;
        expect(value, name).toBeGreaterThanOrEqual(Math.min(before, floor) - EPS);
      }
    });
  });
});

/** Root tokens that carry the terminal level itself (its alphas, the terminal surfaces and the D14 `--term-fg`); every painted value must still match. */
const TERMINAL_MECHANISM = /^var\(--(?:terminal-|surface-terminal\)|surface-pane\)|term-fg\))/;

describe.each(COMBOS)('$label terminal frost covers only the terminal group (glass-settings AC17, #38 AC4, AC10)', (c) => {
  const OUTSIDE = [
    ['chrome', 'shell'],
    ['sheet', 'other'],
    ['chat', 'shell'],
    ['modal', 'shell'],
    ['overlay', 'shell'],
  ] as const;

  it.each(CHROME_FROST_LEVELS)('chrome %s: every terminal level leaves the chrome, Files/Diff/Env/Settings sheet, chat, modals and overlays as terminal Off', (cl) => {
    const drift: string[] = [];
    for (const [region, content] of OUTSIDE) {
      const off = snapshot(tree(c, at(cl, 'off'), region, content));
      for (const tl of FROSTED_TERMINAL) {
        const now = snapshot(tree(c, at(cl, tl), region, content));
        for (const [e, v] of now)
          if (!TERMINAL_MECHANISM.test(e) && v !== off.get(e)) drift.push(`${tl} ${region}/${content} ${e}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it.each(MAC_STATES)('%s: the working area is at least as opaque as the 26eed37 baseline', (_, state) => {
    const regions: (readonly [Region, SheetContent])[] = [['sheet', 'other'], ['chat', 'shell']];
    if (state.terminalLevel === 'off') regions.push(['sheet', 'shell'], ['card', 'shell']);
    for (const [region, content] of regions)
      expect(compositeAlpha(tree(c, state, region, content)), `${region}/${content}`).toBeGreaterThanOrEqual(
        compositeAlpha(tree(c, BASE, region, content)) - EPS,
      );
  });
});

describe.each(COMBOS)('$label Reduce transparency (glass-settings AC23, #38 AC12, AC21)', (c) => {
  it.each(CHROME_FROST_LEVELS.flatMap((cl) => TERMINAL_FROST_LEVELS.map((tl) => [cl, tl] as const)))(
    'chrome %s, terminal %s: every chrome and terminal surface composites to alpha 1, exactly as at Subtle with terminal Off',
    (cl, tl) => {
      for (const region of ['chrome', 'sheet', 'card', 'chat'] as const) {
        const t = tree(c, at(cl, tl, true), region);
        expect(compositeAlpha(t), region).toBeCloseTo(1, 9);
        expect(composites(t), region).toEqual(composites(tree(c, at('subtle', 'off', true), region)));
      }
    },
  );
});

const WORKING_TOKENS = [
  '--text',
  '--text-muted',
  '--accent-soft-text',
  '--accent-soft',
  '--surface-hover',
  '--surface-active',
  '--hue-cyan',
  '--hue-pink',
  '--hue-orange-soft',
  '--hue-yellow',
  '--hue-purple',
  '--danger',
  '--agent-idle',
  '--agent-busy',
  '--agent-blocked',
  '--surface-field',
] as const;

/** Chrome-only tokens with no :root value: the classes that read them fall back to the off-mac colour, which the working area must get. */
const FALLBACK_TOKENS = [
  ['var(--accent-label, var(--accent))', 'var(--accent)'],
  ['var(--accent-mark, var(--accent))', 'var(--accent)'],
  ['var(--git-ahead-chip, rgb(52 211 153 / 0.1))', 'rgb(52 211 153 / 0.1)'],
  ['var(--git-behind-chip, rgb(251 113 133 / 0.1))', 'rgb(251 113 133 / 0.1)'],
  [`var(--focus-outline, ${FOCUS_OUTLINE_BASE})`, FOCUS_OUTLINE_BASE],
] as const;

function lookupRoot(scope: Scope): Scope {
  let s = scope;
  while (s.parent) s = s.parent;
  return s;
}

describe.each(COMBOS)('$label working-area tokens stay the palette values at every level (#38 AC10, AC24, AC30, AC31; glass-settings AC32)', (c) => {
  it.each(MAC_STATES)('%s', (_, state) => {
    const regions: (readonly [Region, SheetContent])[] = [
      ['sheet', 'other'],
      ['chat', 'shell'],
      ['modal', 'shell'],
      ['overlay', 'shell'],
      ['sheet-popover', 'shell'],
    ];
    if (state.terminalLevel === 'off') regions.push(['sheet', 'shell']);
    const rootScope: Tree = { scope: lookupRoot(tree(c, state, 'chrome').scope), layers: [] };
    for (const [region, content] of regions) {
      const t = tree(c, state, region, content);
      const where = `${region}/${content}`;
      for (const name of WORKING_TOKENS) expect(token(t, name), `${where} ${name}`).toEqual(token(rootScope, name));
      for (const s of GIT_LETTERS)
        expect(evalColour(gitLetterExpr(s), t.scope).c, `${where} git ${s}`).toEqual(hex(tailwindColors[GIT_HUES[s]][400]));
      for (const [read, fallback] of FALLBACK_TOKENS)
        expect(evalColour(read, t.scope), `${where} ${read}`).toEqual(evalColour(fallback, rootScope.scope));
    }
  });
});

/** Recorded expressions a popover's own opaque `--panel-strong` hides: the backdrop composites and the sheet surface it covers. */
const POPOVER_HIDDEN = new Set(['@alpha', '@black', '@white', 'var(--surface-sheet)']);

describe.each(COMBOS)('$label the "Add a shell" popover inside the Shell sheet is an overlay (glass-settings AC31)', (c) => {
  const drift = (state: State): string[] => {
    const overlay = snapshot(tree(c, state, 'overlay'));
    return [...snapshot(tree(c, state, 'sheet-popover'))]
      .filter(([e, v]) => !POPOVER_HIDDEN.has(e) && v !== overlay.get(e))
      .map(([e]) => e);
  };

  it.each(MAC_STATES)('%s: every recorded token resolves exactly as a top-level overlay', (_, state) => {
    expect(drift(state)).toEqual([]);
  });

  (isLegacy(c) ? it : it.skip).each([
    ['off', OFF],
    ['on', ON],
    ['off-rt', at('subtle', 'off', true)],
    ['on-rt', at('subtle', 'subtle', true)],
  ] as const)('at Subtle (%s) every recorded token equals the main@6929753 overlay', (recorded, state) => {
    const then = FIXTURE.entries[`${c.label}|${recorded}|overlay|shell`] as readonly number[];
    const now = snapshot(tree(c, state, 'sheet-popover'));
    const mismatched = FIXTURE.exprs.filter((e, i) => {
      const was = recordedValue(then, i, e);
      return was !== undefined && !POPOVER_HIDDEN.has(e) && now.get(e) !== was;
    });
    expect(mismatched).toEqual([]);
  });
});

/** Where the oracle needed `--text` darker (D17 on the chrome; D24 on the frosted Shell sheet and its split cards), as `palette/resolved level`. */
const CHROME_TEXT_LIFTS: readonly string[] = [
  'catppuccin/light medium',
  'catppuccin/light strong',
  'rose-pine/light strong',
];
const SHEET_TEXT_LIFTS: readonly string[] = [
  'catppuccin/light strong',
  'rose-pine/light strong',
];

describe.each(LEGACY_COMBOS)('$label --text lifts (glass-settings AC32, D17, D24)', (c) => {
  const palette = token(tree(c, BASE, 'chrome'), '--text');
  const expectLift = (fg: Colour, lifted: boolean, where: string): void => {
    if (lifted) expect(luminance(fg), `${where} darker`).toBeLessThan(luminance(palette));
    else expect(fg, where).toEqual(palette);
  };

  it.each(MAC_STATES)('%s', (_, state) => {
    const key = `${baseKey(c)} ${state.chromeLevel}`;
    expectLift(token(tree(c, state, 'chrome'), '--text'), CHROME_TEXT_LIFTS.includes(key), 'chrome');
    for (const region of ['sheet', 'card'] as const)
      expectLift(
        token(tree(c, state, region, 'shell'), '--text'),
        state.terminalLevel !== 'off' && SHEET_TEXT_LIFTS.includes(key),
        `${region} on Shell`,
      );
  });

  it('only light catppuccin and rose-pine, and never chrome Subtle, are lifted', () => {
    for (const k of [...CHROME_TEXT_LIFTS, ...SHEET_TEXT_LIFTS])
      expect(k).toMatch(/^(catppuccin|rose-pine)\/light (medium|strong)$/);
  });
});

describe.each(COMBOS)('$label accent and --accent-mark (glass-settings AC33, D18)', (c) => {
  const base = tree(c, BASE, 'chrome');
  const mark = 'var(--accent-mark, var(--accent))';

  it('off mac the accent glyphs paint --accent', () => {
    expect(evalColour(mark, base.scope)).toEqual(token(base, '--accent'));
  });

  it.each(MAC_STATES)('%s: --accent and --accent-text resolve as before in every region; --accent-mark is --accent at Subtle and outside the chrome and frosted Shell sheet', (_, state) => {
    for (const region of ['chrome', 'sheet', 'card', 'chat', 'modal', 'overlay'] as const) {
      const t = tree(c, state, region);
      expect(token(t, '--accent'), `${region} --accent`).toEqual(token(base, '--accent'));
      expect(token(t, '--accent-text'), `${region} --accent-text`).toEqual(token(base, '--accent-text'));
      const hooked = region === 'chrome' || ((region === 'sheet' || region === 'card') && state.terminalLevel !== 'off');
      if (!hooked || state.chromeLevel === 'subtle')
        expect(evalColour(mark, t.scope), `${region} --accent-mark`).toEqual(token(base, '--accent'));
    }
  });

  it('every accent glyph on the chrome reads --accent-mark and is inventoried', () => {
    const glyphs = CHROME_PAINT.filter((p) => /^var\(--accent(?:-mark)?[,)]/.test(p.fg));
    expect(glyphs.map((p) => p.element).sort()).toEqual(
      [
        'project row focus ring',
        'root folder glyph --accent',
        'selected project placeholder dot',
        'status-bar project dot',
        'Tasks run glyph',
      ].sort(),
    );
    for (const p of glyphs) expect(p.fg, p.element).toBe(mark);
  });
});

/** Bare `--accent` classes on the Shell sheet that paint no indicator, with the reason. */
const SHEET_ACCENT_FILLS: Readonly<Record<string, string>> = {
  'bg-[color:var(--accent)]': 'solid accent fill under --accent-text (shell and split action buttons), material-independent',
  'bg-[color:var(--accent)]/10': 'compiles to no CSS (Tailwind v3 drops an opacity modifier on a bare var)',
};

/** Every `--term-*` name the stylesheets declare except `--term-fg`: the ANSI colours, cursor and selection. */
const TERM_TOKENS = [
  ...new Set(RULES.flatMap((r) => r.decls.map(([p]) => p)).filter((p) => p.startsWith('--term-') && p !== '--term-fg')),
].sort();

/** D14: where the oracle needed the root `--term-fg` darker, as `palette/resolved level` (only with a terminal level on). */
const TERM_FG_LIFTS: readonly string[] = [
  'catppuccin/light strong',
  'rose-pine/light strong',
];

describe('root --term-fg lift scope (glass-settings AC31, D14)', () => {
  it('lifts only light catppuccin and rose-pine, never at chrome Subtle', () => {
    for (const k of TERM_FG_LIFTS) expect(k).toMatch(/^(catppuccin|rose-pine)\/light (medium|strong)$/);
  });
});

describe.each(LEGACY_COMBOS)('$label root --term-fg lift (glass-settings AC31, D14)', (c) => {
  const today = token(tree(c, BASE, 'chrome'), '--term-fg');

  it.each(MAC_STATES)('%s', (_, state) => {
    const lifted = TERM_FG_LIFTS.includes(`${baseKey(c)} ${state.chromeLevel}`) && state.terminalLevel !== 'off';
    for (const region of ['chrome', 'sheet', 'card'] as const) {
      const t = tree(c, state, region);
      const fg = token(t, '--term-fg');
      if (lifted) {
        expect(luminance(fg), `${region} darker`).toBeLessThan(luminance(today));
        if (region !== 'chrome') expect(minRatio(fg, composites(t)), `${region} 4.5:1`).toBeGreaterThanOrEqual(CONTRAST_TEXT);
      } else expect(fg, region).toEqual(today);
      const base = tree(c, BASE, region);
      for (const name of TERM_TOKENS)
        expect(resolvedValue(t, [], `var(${name})`), `${region} ${name}`).toBe(resolvedValue(base, [], `var(${name})`));
    }
  });
});

describe('ShellTab repaints the terminal when a level changes (glass-settings AC31)', () => {
  it('the theme observer watches the platform and both level attributes, with theme and palette', () => {
    const src = readFileSync(resolve(RENDERER, 'components/ShellTab.tsx'), 'utf8');
    const filter = /themeObserver\.observe\(document\.documentElement,\s*\{[^}]*attributeFilter:\s*\[([^\]]*)\]/.exec(src)?.[1] ?? '';
    const watched = new Set([...filter.matchAll(/(?:'([\w-]+)'|FROST_ATTR\.(\w+))/g)].map((m) => m[1] ?? FROST_ATTR[m[2] as keyof typeof FROST_ATTR]));
    expect([...watched].sort()).toEqual(
      ['data-theme', 'data-palette', FROST_ATTR.platform, FROST_ATTR.chromeFrost, FROST_ATTR.terminalFrost].sort(),
    );
  });
});

describe.each(COMBOS)('$label menus, popovers and inputs (#38 AC31)', (c) => {
  it.each(['--panel', '--panel-strong', '--chat-surface'])(
    '%s keeps the baseline rgb at alpha 1 in chrome and sheet at every level',
    (name) => {
      const base = token(tree(c, BASE, 'chrome'), name);
      for (const [label, state] of MAC_STATES)
        for (const region of ['chrome', 'sheet'] as const) {
          const mac = token(tree(c, state, region), name);
          expect(mac.a, `${label} ${region}`).toBe(1);
          mac.c.forEach((v, i) => expect(v).toBeCloseTo(base.c[i] ?? -1, 6));
        }
    },
  );
});

describe('pinned exemptions (D13), re-checked at every level', () => {
  it('pins exactly the D13 list', () => {
    expect(D13_DEBT.map((p) => p.join(' '))).toEqual([
      'default light --agent-idle any',
      'catppuccin light --agent-idle any',
      'catppuccin light --agent-busy any',
      'catppuccin light --term-yellow any',
      'catppuccin light --term-cursor any',
      'rose-pine light --agent-busy any',
      'rose-pine light --term-yellow any',
      'rose-pine light --term-cyan any',
    ]);
  });

  const PAINTED: Readonly<Record<string, string>> = {
    '--term-yellow': '--hue-yellow',
    '--term-cyan': '--hue-cyan',
  };

  /** Worst contrast of the pinned token over the surfaces the pin covers: the chrome and selected row in `chromeState`, the terminal sheet in `sheetState`. */
  function worst([palette, resolved, name, surface]: Pin, chromeState: State, sheetState: State): number {
    const combo = COMBOS.find((c) => c.palette === palette && c.theme === resolved) as Combo;
    const painted = PAINTED[name] ?? name;
    const chrome = tree(combo, chromeState, 'chrome');
    const sheet = tree(combo, sheetState, 'sheet');
    const under: Record<Surface, () => number> = {
      chrome: () => minRatio(token(chrome, painted), composites(chrome)),
      'selected-row': () => minRatio(token(chrome, painted), chip(chrome, '--accent-soft')),
      terminal: () => minRatio(token(sheet, painted), composites(sheet)),
    };
    const surfaces: readonly Surface[] =
      surface === 'any' ? ['chrome', 'selected-row', 'terminal'] : [surface];
    return Math.min(...surfaces.map((s) => under[s]()));
  }

  it.each(D13_DEBT.map((p) => [p.join(' '), p] as const))('%s still fails 3:1 at baseline', (_, pin) => {
    expect(worst(pin, BASE, BASE)).toBeLessThan(CONTRAST_GRAPHIC);
  });

  it.each(
    D13_DEBT.flatMap((p) =>
      CHROME_FROST_LEVELS.flatMap((cl) => FROSTED_TERMINAL.map((tl) => [p.join(' '), cl, tl, p] as const)),
    ),
  )('%s still fails at chrome %s, terminal %s (else unpin it)', (_, cl, tl, pin) => {
    expect(worst(pin, at(cl, 'off'), at(cl, tl))).toBeLessThan(CONTRAST_GRAPHIC);
  });
});

describe('catppuccin light chrome cyan (AC16 ruling: darker on mac chrome only)', () => {
  const combos = COMBOS.filter((c) => c.palette === 'catppuccin' && c.resolved === 'light');

  it.each(combos)('$label chrome glyphs read a darker --hue-cyan than the palette at every level', (c) => {
    const palette = token(tree(c, BASE, 'chrome'), '--hue-cyan');
    for (const cl of CHROME_FROST_LEVELS) {
      const chrome = token(tree(c, at(cl, 'off'), 'chrome'), '--hue-cyan');
      expect(chrome.c, cl).not.toEqual(palette.c);
      expect(ratio(chrome, { c: [1, 1, 1], a: 1 }), cl).toBeGreaterThan(ratio(palette, { c: [1, 1, 1], a: 1 }));
    }
  });

  it.each(combos)('$label --term-cyan keeps its palette value everywhere', (c) => {
    const palette = token(tree(c, BASE, 'chrome'), '--term-cyan');
    for (const [label, state] of MAC_STATES)
      for (const region of ['chrome', 'sheet', 'card', 'chat'] as const)
        expect(token(tree(c, state, region), '--term-cyan'), `${label} ${region}`).toEqual(palette);
  });
});

describe('chrome text label lifts (D16: macOS chrome only, lighter in dark themes, darker in light themes)', () => {
  it.each(GIT_LETTERS)(
    'git status %s reads a --git-* token whose fallback is its Tailwind -400 hue, so off mac nothing changes',
    (s) => {
      const m = GIT_TOKEN.exec(gitStatusTextClass(s));
      expect(m?.[1]).toMatch(/^--git-/);
      expect(m?.[2]).toBe(tailwindColors[GIT_HUES[s]][400]);
    },
  );

  it.each(COMBOS)('$label chrome --hue-pink and the deleted letter move toward the theme pole at every level', (c) => {
    const toPole = (lifted: Colour, palette: Colour) =>
      c.resolved === 'dark' ? luminance(lifted) > luminance(palette) : luminance(lifted) < luminance(palette);
    for (const cl of CHROME_FROST_LEVELS) {
      const chrome = tree(c, at(cl, 'off'), 'chrome');
      expect(toPole(token(chrome, '--hue-pink'), token(tree(c, BASE, 'chrome'), '--hue-pink')), cl).toBe(true);
      expect(toPole(evalColour(gitLetterExpr('D'), chrome.scope), { c: hex(tailwindColors.rose[400]), a: 1 }), cl).toBe(true);
    }
  });
});

describe('chrome colour inventory (D17)', () => {
  it('the mac focus rule reads --focus-outline for exactly the styles.css focus selectors', () => {
    const focus = (css: string) =>
      /([^{}]*:focus-visible[^{}]*)\{[^}]*outline[^}]*\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
    const base = splitTop((focus(STYLES)?.[1] ?? '').trim(), ',');
    const mac = focus(FROSTED);
    expect(mac?.[0]).toContain(`outline-color: var(--focus-outline, ${FOCUS_OUTLINE_BASE})`);
    const squash = (sel: string) =>
      sel
        .replace(/\s+/g, ' ')
        .replace(/\s*([(),])\s*/g, '$1')
        .trim();
    expect(squash(mac?.[1] ?? '')).toBe(
      squash(base.map((sel) => `:where(:root[${FROST_ATTR.platform}] [data-chrome-root]) ${sel}`).join(',')),
    );
  });

  it('the mac focus rule adds no specificity over the styles.css focus rule', () => {
    // The styles.css rule loses to an element's own `focus-visible:outline-none` (0,2,0). The mac
    // prefix sits in :where(), so each mac selector keeps exactly its styles.css weight and an
    // outline-none element stays outline-free on mac too.
    const rule = (css: string) =>
      /([^{}]*:focus-visible[^{}]*)\{[^}]*outline[^}]*\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
    const weight = (sel: string): Spec =>
      sel
        .replace(/:where\([^)]*\)/g, '')
        .trim()
        .split(/\s+/)
        .map(specificity)
        .reduce<Spec>((a, b) => addSpec(a, b), [0, 0, 0]);
    const base = splitTop((rule(STYLES)?.[1] ?? '').trim(), ',');
    const mac = splitTop((rule(FROSTED)?.[1] ?? '').trim(), ',');
    expect(mac).toHaveLength(base.length);
    mac.forEach((sel, i) => {
      expect(sel, sel).not.toMatch(/:is\(/);
      expect(weight(sel), sel).toEqual(weight(base[i] ?? ''));
    });
  });


  it('lists every pin once, with a reason, against an inventoried element', () => {
    const elements = CHROME_PAINT.map((p) => p.element);
    expect(new Set(elements).size).toBe(elements.length);
    for (const [element, reason] of Object.entries(D17_PINS)) {
      expect(elements, element).toContain(element);
      expect(reason.length).toBeGreaterThan(20);
    }
  });

  it.each(Object.keys(D17_PINS).flatMap((e) => CHROME_FROST_LEVELS.map((cl) => [e, cl] as const)))(
    '%s still fails at chrome %s (else unpin it)',
    (element, cl) => {
      const p = CHROME_PAINT.find((x) => x.element === element) as ChromePaint;
      const states = MAC_STATES.filter(([, s]) => s.chromeLevel === cl);
      const worst = Math.min(...COMBOS.flatMap((c) => states.map(([, s]) => paintMin(tree(c, s, 'chrome'), p))));
      expect(worst).toBeLessThan(floorOf(p));
    },
  );

  it.each(['SplitGutter.tsx', 'ShellTab.tsx'])(
    '%s paints its accent indicators on the frosted Shell sheet with --accent-mark (glass-settings D18)',
    (src) => {
      const text = readFileSync(resolve(COMPONENTS, src), 'utf8');
      const bare = colourClasses(text).filter(
        (k) => /--accent\)?\]/.test(k) && !/--accent-(?:mark|soft|text|label)/.test(k) && !(k in SHEET_ACCENT_FILLS),
      );
      expect(bare).toEqual([]);
      expect(text).toContain('var(--accent-mark,var(--accent))');
    },
  );

  it.each(['StatusBar.tsx', 'ContextMenu.tsx', 'ToastStack.tsx'])(
    '%s marks its overlay root, so the mac reset keeps chrome lifts out of it (AC31)',
    (src) => {
      const text = readFileSync(resolve(COMPONENTS, src), 'utf8');
      const root =
        src === 'StatusBar.tsx'
          ? between(text, '{open && (', '</div>\n      )}\n    </div>\n  );')
          : text;
      expect(root).toMatch(new RegExp(`\\s${FROST_ATTR.overlay}[\\s>]`));
    },
  );

  it('ShellTabsBar spreads the overlay hook onto both "Add a shell" popover panels, so the reset keeps Shell sheet lifts out of them (the sheet-popover region, AC31)', () => {
    const text = readFileSync(resolve(COMPONENTS, 'ShellTabsBar.tsx'), 'utf8');
    expect(between(text, 'const panelProps = {', '};')).toMatch(new RegExp(`'${FROST_ATTR.overlay}':\\s*''`));
    expect(text.match(/<m\.div\s+\{\.\.\.panelProps\}/g)).toHaveLength(2);
  });

  it('GitPanel reads each --git-* token with the same Tailwind -400 fallback as the status letters', () => {
    const letters = new Map(
      GIT_LETTERS.map((l) => GIT_TOKEN.exec(gitStatusTextClass(l)) as RegExpExecArray).map((m) => [
        m[1],
        m[2],
      ]),
    );
    const reads = [
      ...chromeSource('GitPanel.tsx').matchAll(/var\((--git-[\w-]+),(#[0-9a-f]{6})\)/g),
    ];
    // After the AC33 rev 2 refactor the Git panel no longer renders its own
    // inline diff; the three line-coloured tokens moved with it to DiffTab /
    // SplitDiffView. GitPanel now only reads --git-added and --git-deleted
    // for the ahead/behind chips. Keep at least those two, and keep the
    // fallback-equals-letter-hex invariant for every read that remains.
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const [, name, fallback] of reads) expect(fallback, name).toBe(letters.get(name));
  });
});

/** Every custom property a legacy family overrides on `<html>` in some rule keyed on its `data-palette`. */
const PALETTE_KEYED = [
  ...new Set(
    RULES.filter((r) => r.selectors.some((sel) => /\[data-palette="(catppuccin|rose-pine)"\]/.test(sel))).flatMap((r) =>
      r.decls.map(([p]) => p).filter((p) => p.startsWith('--')),
    ),
  ),
].sort();

/** The root states AC13 walks: Frosted chrome off, then every mac state. */
const ROOT_STATES: readonly (readonly [string, State])[] = [['Frosted chrome off', BASE], ...MAC_STATES];

describe.each(NEW_COMBOS)('$label every palette token resolves from its own family (settings-tabs-themes AC13)', (c) => {
  it('the legacy palette-keyed token set is non-empty', () => {
    expect(PALETTE_KEYED).toContain('--bg');
    expect(PALETTE_KEYED).toContain('--chrome-solid');
  });

  it.each(ROOT_STATES)('%s: html takes every palette-keyed token from a [data-palette] rule of this family', (_, state) => {
    const path = regionPath(c, state, 'chrome', 'shell').slice(0, 1);
    const env: Env = { light: c.theme === 'system-light', reduceTransparency: state.reduceTransparency };
    const won = winners(RULES, path, env);
    const stray = PALETTE_KEYED.flatMap((name) => {
      const hit = won.get(name);
      const own = hit?.source.includes(`[data-palette="${c.palette}"]`) ?? false;
      if (!hit && legacyOnlyInLevels(name, state)) return [];
      return own ? [] : [`${name} <- ${hit ? `${hit.file}: ${hit.source}` : 'undeclared'}`];
    });
    expect(stray, `${c.label}: tokens inherited from a metaIDE block`).toEqual([]);
  });
});

/** Tokens legacy families set only in rules that need an attribute this state lacks (a level, a terminal level or Frosted chrome itself). */
function legacyOnlyInLevels(name: string, state: State): boolean {
  const legacy = LEGACY_COMBOS.filter((c) => c.palette !== 'default');
  return legacy.every((c) => {
    const path = regionPath(c, state, 'chrome', 'shell').slice(0, 1);
    return !winners(RULES, path, { light: c.theme === 'system-light', reduceTransparency: state.reduceTransparency }).has(name);
  });
}

describe.each(NEW_COMBOS)('$label terminal colours stay the palette values at every level (settings-tabs-themes AC13)', (c) => {
  it.each(MAC_STATES)('%s', (_, state) => {
    for (const region of ['chrome', 'sheet', 'card'] as const) {
      const t = tree(c, state, region);
      const base = tree(c, BASE, region);
      for (const name of TERM_TOKENS)
        expect(resolvedValue(t, [], `var(${name})`), `${c.label} ${region} ${name}`).toBe(resolvedValue(base, [], `var(${name})`));
    }
  });
});
