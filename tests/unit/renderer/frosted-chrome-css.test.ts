/**
 * Static guards on `frosted-chrome.css` and `frosted-glass-levels.css` (spec macos-frosted-chrome AC12, AC21,
 * AC25a, plan §2.1 and §4; spec macos-frosted-glass-settings AC23, AC29, D14, D15; spec linux-wayland-frosted-glass
 * AC9 to AC11, D3): every selector in both files is gated on the presence of `:root[data-platform]` and no
 * selector qualifies `data-platform` by value, so macOS and Linux share one cascade and nothing matches where the
 * attribute is absent (Windows, Frosted chrome off), except the one Linux transparent-window underlay, which
 * paints only html, only while `data-platform` is absent, over opaque black (AC7); the stylesheets key on the exact `FROST_ATTR` strings, no
 * glass surface adds a `backdrop-filter` or `filter`, each glass surface token has exactly two declarations
 * across both files (the base rule and the Reduce transparency override, which maps it to its solid source
 * and never reads a setting), every palette block and every level block declares its kind's token set, so
 * the most specific matching block always decides every token, every glass alpha stays inside the
 * visible-effect cap, and the level file holds nothing but level blocks and the D14 `--term-fg` rules.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FROST_ATTR } from '@renderer/frosted-chrome-contract';
import { THEME_FAMILY_IDS, type ThemeFamily } from '@renderer/theme/theme-contract';
import { stylesheetFiles, themeFileFamily } from './helpers/css-cascade';

const read = (file: string): string =>
  readFileSync(resolve(__dirname, '../../../src/renderer', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** Each family file under `themes/` (registry order of import), with its family. */
const THEME_FILES = stylesheetFiles().flatMap((file) => {
  const family = themeFileFamily(file);
  return family ? [{ file, family, css: read(file) }] : [];
});

interface Rule {
  readonly selectors: readonly string[];
  readonly body: string;
  readonly media: readonly string[];
}

/** Splits a selector list on the commas outside parentheses, so `:is(a, b)` stays one selector. */
function topLevelSplit(prelude: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  [...prelude].forEach((ch, i) => {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(prelude.slice(start, i).trim());
      start = i + 1;
    }
  });
  return [...parts, prelude.slice(start).trim()];
}

function rules(src: string, media: readonly string[] = []): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('{', i);
    if (open < 0) break;
    let depth = 0;
    let close = open;
    for (; close < src.length; close++) {
      if (src[close] === '{') depth++;
      else if (src[close] === '}' && --depth === 0) break;
    }
    const prelude = src.slice(i, open).trim();
    const body = src.slice(open + 1, close);
    if (prelude.startsWith('@media')) out.push(...rules(body, [...media, prelude.slice(6).trim()]));
    else out.push({ selectors: topLevelSplit(prelude), body, media });
    i = close + 1;
  }
  return out;
}

const GATE = `:root[${FROST_ATTR.platform}]`;
const gated = (r: Rule): boolean => r.selectors.every((s) => s.startsWith(GATE));
const isLevel = (r: Rule): boolean => r.selectors.some((s) => s.includes(`[${FROST_ATTR.chromeFrost}`));
const THEME_RULES = THEME_FILES.flatMap(({ file, family, css }) => rules(css).map((rule) => ({ file, family, rule })));
/** A family file's frosted rules split as the shared files are: palette blocks join frosted-chrome.css, level blocks and level --term-fg rules join frosted-glass-levels.css. */
const THEME_FROSTED = THEME_RULES.filter(({ rule }) => gated(rule) && !isLevel(rule)).map(({ rule }) => rule);
const THEME_LEVELS = THEME_RULES.filter(({ rule }) => gated(rule) && isLevel(rule)).map(({ rule }) => rule);
const FROSTED = read('frosted-chrome.css');
const LEVELS = read('frosted-glass-levels.css');
const FROSTED_RULES = [...rules(FROSTED), ...THEME_FROSTED];
const LEVEL_RULES = [...rules(LEVELS), ...THEME_LEVELS];
const RULES = [...FROSTED_RULES, ...LEVEL_RULES];
const CSS = [FROSTED, LEVELS, ...THEME_FILES.map((f) => f.css)].join('\n');
/** Families with their own blocks (every family but metaIDE, whose blocks carry no data-palette). */
const PALETTES = THEME_FAMILY_IDS.filter((f): f is Exclude<ThemeFamily, 'default'> => f !== 'default');
const PALETTE_KEYS = ['', ...PALETTES.map((p) => `[data-palette="${p}"]`)];
const UNDERLAY = `:root[${FROST_ATTR.transparentWindow}]:not([${FROST_ATTR.platform}])`;
const RT = '(prefers-reduced-transparency: reduce)';
const GLASS = ['--surface-chrome', '--surface-terminal', '--surface-pane'] as const;
const SOLID_SOURCE: Record<(typeof GLASS)[number], string> = {
  '--surface-chrome': 'var(--chrome-solid)',
  '--surface-terminal': 'var(--sheet-solid)',
  '--surface-pane': 'var(--pane-solid)',
};

function decls(body: string): [string, string][] {
  return body
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]);
}

const PALETTE_SELECTORS = [
  `${GATE}, ${GATE}[data-theme="dark"]`,
  `${GATE}[data-theme="light"]`,
  `${GATE}:not([data-theme])`,
  ...PALETTES.flatMap((p) => [
    `${GATE}[data-palette="${p}"]`,
    `${GATE}[data-palette="${p}"][data-theme="light"]`,
    `${GATE}[data-palette="${p}"]:not([data-theme])`,
  ]),
];

/** Glass alphas a palette or level block sets: chrome, then the Shell sheet and split card per terminal level. */
const ALPHA_TOKENS = [
  '--chrome-glass-alpha',
  '--terminal-glass-alpha',
  '--terminal-pane-alpha',
  '--terminal-medium-glass-alpha',
  '--terminal-medium-pane-alpha',
  '--terminal-strong-glass-alpha',
  '--terminal-strong-pane-alpha',
];

/** Lift tokens both block kinds set (the Subtle values in a palette block, the level values in a level block). */
const LIFT_TOKENS = [
  '--chrome-text-muted',
  '--chrome-chip-text',
  '--terminal-text-muted',
  '--terminal-medium-text-muted',
  '--terminal-strong-text-muted',
  '--chrome-hue-pink',
  '--chrome-git-modified',
  '--chrome-git-added',
  '--chrome-git-deleted',
  '--chrome-git-untracked',
  '--chrome-accent-label',
  '--chrome-hue-cyan',
  '--chrome-hue-yellow',
  '--chrome-hue-purple',
  '--chrome-danger',
  '--chrome-agent-idle',
  '--chrome-agent-busy',
  '--chrome-agent-blocked',
  '--chrome-focus-ring',
];

/** Solids a palette block sets and a level block never touches, so every level paints the same solids, opaque panels and markdown sheet. */
const SOLID_TOKENS = ['--chrome-solid', '--sheet-solid', '--pane-solid', '--panel', '--panel-strong', '--chat-surface'];

const PALETTE_TOKENS = [...ALPHA_TOKENS, ...LIFT_TOKENS, ...SOLID_TOKENS].sort();

/** Hooks only a level block sets; at Subtle they are undeclared, so their readers fall back to the palette. */
const LEVEL_HOOKS = [
  '--chrome-text',
  '--chrome-accent-mark',
  '--terminal-text',
  '--terminal-accent-mark',
  '--terminal-agent-idle',
  '--terminal-agent-busy',
  '--terminal-agent-blocked',
];

const LEVEL_TOKENS = [...ALPHA_TOKENS, ...LIFT_TOKENS, ...LEVEL_HOOKS].sort();

const LEVELS_OF = ['medium', 'strong'] as const;

/** The level block selector for a palette block selector: each compound gains `[data-chrome-frost]` before any `:not()`. */
function levelSelector(palette: string, level: string): string {
  return palette
    .split(', ')
    .map((s) => s.replace(/(:not\(\[data-theme\]\))?$/, `[${FROST_ATTR.chromeFrost}="${level}"]$1`))
    .join(', ');
}

const LEVEL_SELECTORS = LEVELS_OF.flatMap((level) => PALETTE_SELECTORS.map((p) => levelSelector(p, level)));

function paletteBlock(selector: string, from: readonly Rule[] = FROSTED_RULES): Rule {
  const found = from.filter((r) => r.selectors.join(', ') === selector);
  expect(found, selector).toHaveLength(1);
  return found[0] as Rule;
}

describe('frosted-chrome.css and frosted-glass-levels.css', () => {
  it('has rules to check', () => {
    expect(RULES.length).toBeGreaterThan(5);
  });

  it(`gates every selector on ${GATE}, bar the transparent-window underlay (AC25a, linux AC7, AC11)`, () => {
    for (const rule of RULES)
      // A zero-specificity `:where(<gate> …)` prefix still gates the selector on the attribute.
      for (const s of rule.selectors)
        expect(s.startsWith(GATE) || s.startsWith(`:where(${GATE}`) || s === UNDERLAY, s).toBe(true);
  });

  it('paints a Linux transparent window with Frosted chrome off as before: html is --bg over opaque black, nothing else changes (linux AC7)', () => {
    const marked = RULES.filter((r) => r.selectors.some((s) => s.includes(FROST_ATTR.transparentWindow)));
    expect(marked.map((r) => [r.selectors, r.media, decls(r.body)])).toEqual([
      [[UNDERLAY], [], [['background', 'linear-gradient(var(--bg), var(--bg)), #000000']]],
    ]);
    expect(LEVELS).not.toContain(FROST_ATTR.transparentWindow);
  });

  it(`never qualifies ${FROST_ATTR.platform} by value, so every frost platform shares one cascade (linux AC9, AC10, D3)`, () => {
    expect(CSS).not.toMatch(new RegExp(`${FROST_ATTR.platform}\\s*[~|^$*]?=`));
  });

  it('uses only the light colour-scheme and Reduce transparency (reduce and no-preference) media queries', () => {
    const queries = new Set(RULES.flatMap((r) => r.media));
    expect([...queries].sort()).toEqual(['(prefers-color-scheme: light)', '(prefers-reduced-transparency: no-preference)', RT].sort());
  });

  it('keys on the exact FROST_ATTR strings and no other data attribute besides theme, palette and the chat view', () => {
    const attrs = new Set([...CSS.matchAll(/\[(data-[\w-]+)/g)].map((m) => m[1]));
    expect([...attrs].sort()).toEqual(
      [
        FROST_ATTR.platform,
        FROST_ATTR.chromeFrost,
        FROST_ATTR.terminalFrost,
        FROST_ATTR.chromeRoot,
        FROST_ATTR.sheetContent,
        FROST_ATTR.overlay,
        FROST_ATTR.transparentWindow,
        'data-theme',
        'data-palette',
        'data-view',
      ].sort(),
    );
    expect(CSS).toContain(`[${FROST_ATTR.sheetContent}="shell"]`);
    expect(CSS).toContain(`[${FROST_ATTR.terminalFrost}]`);
    expect(CSS).not.toContain('[data-frost-terminal');
    expect(CSS).toContain(`[${FROST_ATTR.chromeRoot}]`);
    expect(CSS).toContain('[data-view="chat"]');
    expect(CSS).toContain(`[${FROST_ATTR.overlay}]`);
    for (const level of ['subtle', 'medium', 'strong'])
      expect(FROSTED).toContain(`[${FROST_ATTR.terminalFrost}="${level}"]`);
    for (const level of LEVELS_OF) expect(LEVELS).toContain(`[${FROST_ATTR.chromeFrost}="${level}"]`);
  });

  it('adds no backdrop-filter or filter (plan §4)', () => {
    for (const rule of RULES)
      for (const [prop] of decls(rule.body))
        expect(prop, rule.selectors.join()).not.toMatch(/(^|-)filter$/);
  });

  it.each(GLASS)(
    'declares %s exactly twice: the base rule and the Reduce transparency override',
    (name) => {
      const holders = RULES.filter((r) => decls(r.body).some(([p]) => p === name));
      expect(holders.map((r) => [r.selectors.join(', '), r.media.join(' ')])).toEqual([
        [GATE, ''],
        [GATE, RT],
      ]);
    },
  );

  it('maps every glass surface to its opaque source under Reduce transparency, without reading the setting (AC12, AC21)', () => {
    const rt = RULES.filter((r) => r.media.includes(RT));
    expect(rt.map((r) => r.selectors.join(', '))).toEqual([GATE]);
    const body = new Map(decls(rt[0]?.body ?? ''));
    for (const name of GLASS) expect(body.get(name), name).toBe(SOLID_SOURCE[name]);
    for (const attr of [FROST_ATTR.chromeFrost, FROST_ATTR.terminalFrost])
      expect(rt[0]?.selectors.join() ?? '', attr).not.toContain(attr);
  });

  it('makes html and body transparent so only the app layers sit on the material', () => {
    const rule = RULES.find(
      (r) => r.selectors.includes(GATE) && r.selectors.includes(`${GATE} body`),
    );
    expect(new Map(decls(rule?.body ?? '')).get('background')).toBe('transparent');
  });

  it.each(PALETTE_SELECTORS)(
    'palette block %s declares exactly the palette token set',
    (selector) => {
      const block = paletteBlock(selector);
      expect(
        decls(block.body)
          .map(([p]) => p)
          .sort(),
      ).toEqual(PALETTE_TOKENS);
    },
  );

  it('puts the system-follow palette blocks inside the light colour-scheme query only', () => {
    for (const selector of PALETTE_SELECTORS) {
      const block = paletteBlock(selector);
      expect(block.media, selector).toEqual(
        selector.endsWith(':not([data-theme])') ? ['(prefers-color-scheme: light)'] : [],
      );
    }
  });

  it('keeps each system-follow block identical to its explicit light block', () => {
    for (const p of PALETTE_KEYS) {
      expect(decls(paletteBlock(`${GATE}${p}:not([data-theme])`).body)).toEqual(
        decls(paletteBlock(`${GATE}${p}[data-theme="light"]`).body),
      );
    }
  });

  it('sets every glass alpha inside the visible-effect cap (0 <= alpha <= 0.8745, D11), at every level', () => {
    const blocks = [
      ...PALETTE_SELECTORS.map((s) => paletteBlock(s)),
      ...LEVEL_SELECTORS.map((s) => paletteBlock(s, LEVEL_RULES)),
    ];
    for (const block of blocks) {
      const body = new Map(decls(block.body));
      for (const name of ALPHA_TOKENS) {
        const a = Number(body.get(name));
        expect(a, `${block.selectors.join()} ${name}`).toBeGreaterThanOrEqual(0);
        expect(a, `${block.selectors.join()} ${name}`).toBeLessThanOrEqual(0.8745);
      }
    }
  });

  it.each(LEVEL_SELECTORS)('level block %s declares exactly the level token set', (selector) => {
    expect(
      decls(paletteBlock(selector, LEVEL_RULES).body)
        .map(([p]) => p)
        .sort(),
    ).toEqual(LEVEL_TOKENS);
  });

  it('puts the system-follow level blocks inside the light colour-scheme query only, identical to their light block', () => {
    for (const level of LEVELS_OF)
      for (const p of PALETTE_KEYS) {
        const system = paletteBlock(levelSelector(`${GATE}${p}:not([data-theme])`, level), LEVEL_RULES);
        const light = paletteBlock(levelSelector(`${GATE}${p}[data-theme="light"]`, level), LEVEL_RULES);
        expect(system.media).toEqual(['(prefers-color-scheme: light)']);
        expect(light.media).toEqual([]);
        expect(decls(system.body)).toEqual(decls(light.body));
      }
  });

  it('keeps the level hooks out of frosted-chrome.css, so Subtle reads the palette through their fallbacks', () => {
    for (const rule of FROSTED_RULES)
      for (const [p] of decls(rule.body)) expect(LEVEL_HOOKS, rule.selectors.join()).not.toContain(p);
  });

  it('holds only level blocks and D14 --term-fg rules in frosted-glass-levels.css (glass-settings D14, D15)', () => {
    const levelBlocks = new Set(LEVEL_SELECTORS);
    const termFg = LEVEL_RULES.filter((r) => !levelBlocks.has(r.selectors.join(', ')));
    expect(LEVEL_RULES.length - termFg.length).toBe(LEVEL_SELECTORS.length);
    expect(termFg.length).toBeGreaterThan(0);
    for (const rule of termFg) {
      expect(decls(rule.body).map(([p]) => p), rule.selectors.join()).toEqual(['--term-fg']);
      for (const s of rule.selectors) {
        expect(s).toMatch(new RegExp(`\\[data-palette="(${PALETTES.join('|')})"\\]`));
        expect(s).toMatch(/\[data-theme="light"\]|:not\(\[data-theme\]\)/);
        expect(s).toMatch(new RegExp(`\\[${FROST_ATTR.chromeFrost}="(medium|strong)"\\]`));
        expect(s).toContain(`[${FROST_ATTR.terminalFrost}]`);
      }
    }
  });

  it('never redeclares --accent, --text or an ANSI --term-* colour (glass-settings D14, D18)', () => {
    for (const rule of RULES)
      for (const [p] of decls(rule.body)) {
        expect(p, rule.selectors.join()).not.toBe('--accent');
        if (p.startsWith('--term-')) expect(p, rule.selectors.join()).toBe('--term-fg');
        if (p === '--text') expect(rule.selectors.join(), 'only the chrome, its resets and the frosted Shell sheet').toMatch(/data-chrome-root/);
      }
  });
});

describe('theme family files (settings-tabs-themes §2.3, AC11, AC13)', () => {
  it('main.tsx imports the Nord and Tokyo Night family files (the older families live in the shared files)', () => {
    expect(THEME_FILES.map((f) => f.family)).toEqual(['nord', 'tokyonight']);
  });

  it.each(THEME_FILES)('$file keys every selector on its own family', ({ file, family, css }) => {
    const own = `[data-palette="${family}"]`;
    const strays = rules(css).flatMap((r) => r.selectors.filter((sel) => !sel.includes(own)));
    expect(strays, `${file}: selectors without ${own}`).toEqual([]);
  });

  it.each(THEME_FILES)('$file gates every frosted selector on the platform attribute, at the root', ({ file, css }) => {
    const mixed = rules(css).filter((r) => r.selectors.some((sel) => sel.includes(FROST_ATTR.platform)) && !gated(r));
    expect(mixed.map((r) => r.selectors.join(', ')), file).toEqual([]);
  });

  it.each(THEME_FILES)('$file uses only the light colour-scheme and Reduce transparency media queries', ({ file, css }) => {
    const queries = new Set(rules(css).flatMap((r) => r.media));
    for (const q of queries) expect([`(prefers-color-scheme: light)`, RT, '(prefers-reduced-transparency: no-preference)'], `${file} ${q}`).toContain(q);
  });
});
