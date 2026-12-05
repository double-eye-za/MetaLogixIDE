/**
 * Shared CSS cascade engine for the theme contrast oracles (plan settings-tabs-themes §2.1, A2-5). It parses
 * the renderer stylesheets in `main.tsx` import order (`styles.css`, `frosted-chrome.css`,
 * `frosted-glass-levels.css`, then every `themes/*.css` family file), cascades them onto a modelled element
 * path (html, body, chrome root, sheet, split card, chat column, modal and overlay layers) with specificity,
 * source order, `@media` conditions and inline declarations on `<html>` (the accent overrides), and resolves
 * custom properties where they are declared, as CSS does. `tree()` builds a region for one family × theme ×
 * frost state and `composites()` flattens its painted layers over the black-to-white material envelope, so
 * every oracle measures the same opaque surface. Parsed rules are memoised once per file.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { REFERENCE_MATERIALS } from '@renderer/markdown/mermaid/paletteContract';
import { FROST_ATTR, type SheetContent } from '@renderer/frosted-chrome-contract';
import { MODAL_CLASSES } from '@renderer/modal-glass';
import type { ChromeFrostLevel, FrostPlatform, TerminalFrostLevel } from '@shared/frosted-glass';
import { THEME_FAMILY_IDS, type ThemeFamily } from '@renderer/theme/theme-contract';
import { hex, ratio, type Colour } from './modal-composite';

export type { Colour };
export type Spec = readonly [number, number, number];
export type Decl = readonly [string, string];

export interface Rule {
  readonly selectors: readonly string[];
  readonly decls: readonly Decl[];
  readonly media: readonly string[];
  readonly order: number;
  readonly file: string;
}

export const RENDERER = resolve(__dirname, '../../../../src/renderer');

/** The stylesheet files in `main.tsx` import order, family files last in their import order. */
export function stylesheetFiles(): string[] {
  const main = readFileSync(resolve(RENDERER, 'main.tsx'), 'utf8');
  const imported = [...main.matchAll(/^import '\.\/([\w/.-]+\.css)';$/gm)].map((m) => m[1] as string);
  const themes = readdirSync(resolve(RENDERER, 'themes'))
    .filter((f) => f.endsWith('.css'))
    .map((f) => `themes/${f}`);
  const missing = themes.filter((f) => !imported.includes(f));
  if (missing.length) throw new Error(`theme files not imported by main.tsx: ${missing.join(', ')}`);
  return imported;
}

/** The family a `themes/<file>.css` belongs to, or `null` for a shared stylesheet. */
export function themeFileFamily(file: string): ThemeFamily | null {
  const m = /^themes\/([\w-]+)\.css$/.exec(file);
  if (!m) return null;
  const family = THEME_FAMILY_IDS.find((f) => f === m[1]);
  if (!family) throw new Error(`themes/${m[1]}.css names no registered family`);
  return family;
}

const sourceCache = new Map<string, string>();

/** Raw text of a renderer stylesheet, read once. */
export function readCss(file: string): string {
  const hit = sourceCache.get(file);
  if (hit !== undefined) return hit;
  const text = readFileSync(resolve(RENDERER, file), 'utf8');
  sourceCache.set(file, text);
  return text;
}

export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

function closingBrace(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return i;
  }
  throw new Error(`unbalanced brace at ${open}`);
}

/** Splits on `sep` outside parentheses and brackets. */
export function splitTop(src: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === sep && depth === 0) {
      parts.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(src.slice(start).trim());
  return parts.filter((p) => p.length > 0);
}

export function parseDecls(body: string): [string, string][] {
  return splitTop(body, ';').flatMap((d) => {
    const colon = d.indexOf(':');
    return colon < 0 ? [] : [[d.slice(0, colon).trim(), d.slice(colon + 1).trim()] as [string, string]];
  });
}

/** Flat style rules with their `@media` conditions; other at-rules are skipped. */
export function parseRules(css: string, orderBase: number, file = 'inline'): Rule[] {
  const rules: Rule[] = [];
  const walk = (src: string, media: readonly string[]): void => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) return;
      const semi = src.indexOf(';', i);
      if (semi >= 0 && semi < open) {
        i = semi + 1;
        continue;
      }
      const prelude = src.slice(i, open).trim();
      const close = closingBrace(src, open);
      const body = src.slice(open + 1, close);
      if (prelude.startsWith('@media')) walk(body, [...media, prelude.slice('@media'.length).trim()]);
      else if (!prelude.startsWith('@'))
        rules.push({ selectors: splitTop(prelude, ','), decls: parseDecls(body), media, order: orderBase + rules.length, file });
      i = close + 1;
    }
  };
  walk(stripComments(css), []);
  return rules;
}

const rulesCache = new Map<string, Rule[]>();

/** Parsed rules of one stylesheet at its import position, memoised. */
export function rulesOf(file: string): Rule[] {
  const hit = rulesCache.get(file);
  if (hit) return hit;
  const index = stylesheetFiles().indexOf(file);
  if (index < 0) throw new Error(`${file} is not imported by main.tsx`);
  const parsed = parseRules(readCss(file), index * 100_000, file);
  rulesCache.set(file, parsed);
  return parsed;
}

/** Every rule of every renderer stylesheet, in cascade order. */
export function allRules(): Rule[] {
  return stylesheetFiles().flatMap(rulesOf);
}

export interface El {
  readonly tag: string;
  readonly root?: boolean;
  readonly attrs: Readonly<Record<string, string>>;
  readonly classes?: readonly string[];
  /** Utility-class declarations (Tailwind), cascaded as one class ahead of every stylesheet rule. */
  readonly utility?: readonly Decl[];
  /** Inline `style` declarations (CSSOM `setProperty`), which beat every stylesheet declaration. */
  readonly inline?: readonly Decl[];
}

export function addSpec(a: Spec, b: Spec): Spec {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

const TOKEN = /\[[^\]]+\]|:not\([^)]*\)|:root|::?[\w-]+(?:\([^)]*\))?|\.[\w-]+|\*|[a-z][\w-]*/gy;

function matchAttr(token: string, el: El): boolean {
  const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(token);
  if (!m?.[1]) return false;
  const value = el.attrs[m[1]];
  return m[2] === undefined ? value !== undefined : value === m[2];
}

function tokens(compound: string): string[] | null {
  TOKEN.lastIndex = 0;
  const found: string[] = [];
  for (let m = TOKEN.exec(compound); m; m = TOKEN.exec(compound)) found.push(m[0]);
  return found.join('') === compound ? found : null;
}

export function specificity(compound: string): Spec {
  return (tokens(compound) ?? []).reduce<Spec>(
    (s, t) => {
      if (t === '*') return s;
      if (t.startsWith(':not(')) return addSpec(s, specificity(t.slice(5, -1)));
      return /^[a-z]/.test(t) ? addSpec(s, [0, 0, 1]) : addSpec(s, [0, 1, 0]);
    },
    [0, 0, 0],
  );
}

function matchToken(t: string, el: El): boolean {
  if (t === '*') return true;
  if (t === ':root') return el.root === true;
  if (t.startsWith('[')) return matchAttr(t, el);
  if (t.startsWith(':not(')) return !matchCompound(t.slice(5, -1), el);
  if (t.startsWith('.')) return el.classes?.includes(t.slice(1)) === true;
  return /^[a-z]/.test(t) && el.tag === t;
}

/** Specificity of a compound selector, or `null` when it does not match `el` (unknown parts never match). */
function matchCompound(compound: string, el: El): Spec | null {
  const parts = tokens(compound);
  return parts?.every((t) => matchToken(t, el)) ? specificity(compound) : null;
}

/** Specificity of a descendant selector against the element at the end of `path`, or `null`. */
export function matchSelector(selector: string, path: readonly El[]): Spec | null {
  if (selector.includes('>') || selector.includes('+') || selector.includes('~')) return null;
  const compounds = selector.split(/\s+/);
  const last = compounds.pop();
  const target = path[path.length - 1];
  if (last === undefined || !target) return null;
  let spec = matchCompound(last, target);
  if (!spec) return null;
  let at = path.length - 2;
  for (let c = compounds.length - 1; c >= 0; c--) {
    const compound = compounds[c] ?? '';
    let found: Spec | null = null;
    for (; at >= 0 && !found; at--) found = matchCompound(compound, path[at] as El);
    if (!found) return null;
    spec = addSpec(spec, found);
  }
  return spec;
}

export interface Env {
  readonly light: boolean;
  readonly reduceTransparency: boolean;
}

function mediaMatches(query: string, env: Env): boolean {
  if (/^\(prefers-color-scheme:\s*light\)$/.test(query)) return env.light;
  if (/^\(prefers-reduced-transparency:\s*reduce\)$/.test(query)) return env.reduceTransparency;
  if (/^\(prefers-reduced-transparency:\s*no-preference\)$/.test(query)) return !env.reduceTransparency;
  return false;
}

function compareSpec(a: Spec, b: Spec): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** One winning-or-losing declaration and where it came from: the matched selector of its rule, or `inline` / `utility`. */
export interface Hit {
  readonly spec: Spec;
  readonly order: number;
  readonly index: number;
  readonly decl: Decl;
  readonly source: string;
  readonly file: string;
}

/** Every declaration that applies to the element at the end of `path`, in ascending cascade priority. */
export function cascadeHits(rules: readonly Rule[], path: readonly El[], env: Env): Hit[] {
  const el = path[path.length - 1] as El;
  const hits: Hit[] = [];
  (el.utility ?? []).forEach((decl, index) => hits.push({ spec: [0, 1, 0], order: -1, index, decl, source: 'utility', file: 'utility' }));
  for (const rule of rules) {
    if (!rule.media.every((q) => mediaMatches(q, env))) continue;
    const matched = rule.selectors
      .map((s) => [s, matchSelector(s, path)] as const)
      .filter((m): m is readonly [string, Spec] => m[1] !== null)
      .sort((a, b) => compareSpec(a[1], b[1]));
    const best = matched[matched.length - 1];
    if (!best) continue;
    rule.decls.forEach((decl, index) => hits.push({ spec: best[1], order: rule.order, index, decl, source: best[0], file: rule.file }));
  }
  hits.sort((a, b) => compareSpec(a.spec, b.spec) || a.order - b.order || a.index - b.index);
  (el.inline ?? []).forEach((decl, index) => hits.push({ spec: [9, 9, 9], order: Infinity, index, decl, source: 'inline', file: 'inline' }));
  return hits;
}

/** The cascaded declarations of the element at the end of `path`. */
export function cascade(rules: readonly Rule[], path: readonly El[], env: Env): Map<string, string> {
  return new Map(cascadeHits(rules, path, env).map((h) => h.decl));
}

/** The winning hit per property of the element at the end of `path`. */
export function winners(rules: readonly Rule[], path: readonly El[], env: Env): Map<string, Hit> {
  return new Map(cascadeHits(rules, path, env).map((h) => [h.decl[0], h]));
}

export interface Scope {
  readonly decls: Map<string, string>;
  readonly parent?: Scope;
}

export function lookup(name: string, scope: Scope | undefined): { expr: string; scope: Scope } | null {
  for (let s = scope; s; s = s.parent) {
    const expr = s.decls.get(name);
    if (expr !== undefined) return { expr, scope: s };
  }
  return null;
}

function varArgs(expr: string): [string, string | undefined] {
  const [name, ...rest] = splitTop(expr.slice(4, -1), ',');
  return [name ?? '', rest.length ? rest.join(',') : undefined];
}

export function evalNumber(expr: string, scope: Scope): number {
  const e = expr.trim();
  if (e.startsWith('var(')) {
    const [name, fallback] = varArgs(e);
    const hit = lookup(name, scope);
    if (hit) return evalNumber(hit.expr, hit.scope);
    if (fallback !== undefined) return evalNumber(fallback, scope);
    throw new Error(`undefined number ${name}`);
  }
  const n = Number(e);
  if (Number.isNaN(n)) throw new Error(`not a number: ${e}`);
  return n;
}

const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const delin = (v: number): number => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

function toOklab(rgb: readonly number[]): number[] {
  const [r, g, b] = rgb.map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L = 0, A = 0, B = 0]: readonly number[]): Colour['c'] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => Math.min(1, Math.max(0, delin(v)))) as unknown as Colour['c'];
}

/** `color-mix(in oklab, x p, y)` with premultiplied alpha, as CSS Color 5 specifies. */
function mixOklab(x: Colour, y: Colour, p: number): Colour {
  const a = x.a * p + y.a * (1 - p);
  if (a === 0) return { c: [0, 0, 0], a: 0 };
  const X = toOklab(x.c);
  const Y = toOklab(y.c);
  return { c: fromOklab(X.map((v, i) => (v * x.a * p + (Y[i] ?? 0) * y.a * (1 - p)) / a)), a };
}

/** `color-mix(in srgb, x p, y)` with premultiplied alpha. */
function mixSrgb(x: Colour, y: Colour, p: number): Colour {
  const a = x.a * p + y.a * (1 - p);
  if (a === 0) return { c: [0, 0, 0], a: 0 };
  return { c: x.c.map((v, i) => (v * x.a * p + (y.c[i] ?? 0) * y.a * (1 - p)) / a) as unknown as Colour['c'], a };
}

function mixArg(arg: string, scope: Scope): { colour: Colour; pct?: number } {
  const m = /^(.*?)\s+([\d.]+)%$/.exec(arg.trim());
  return m?.[1] !== undefined && m[2] !== undefined
    ? { colour: evalColour(m[1], scope), pct: Number(m[2]) / 100 }
    : { colour: evalColour(arg, scope) };
}

function evalRelative(body: string, scope: Scope): Colour {
  const parts = splitTop(body.slice('from '.length).trim(), ' ');
  const [origin, r, g, b, slash, alpha] = parts;
  if (origin === undefined || `${r} ${g} ${b}` !== 'r g b' || (slash !== undefined && slash !== '/'))
    throw new Error(`unsupported relative colour: rgb(${body})`);
  const base = evalColour(origin, scope);
  return { c: base.c, a: alpha === undefined ? base.a : evalNumber(alpha, scope) };
}

function evalRgbFunction(body: string, scope: Scope): Colour {
  if (body.startsWith('from ')) return evalRelative(body, scope);
  const nums = body
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((n) => evalNumber(n, scope));
  const [r = 0, g = 0, b = 0, a = 1] = nums;
  return { c: [r / 255, g / 255, b / 255], a };
}

function evalMix(args: string, scope: Scope, e: string): Colour {
  const [space, a, b] = splitTop(args, ',');
  if ((space !== 'in oklab' && space !== 'in srgb') || a === undefined || b === undefined)
    throw new Error(`unsupported color-mix: ${e}`);
  const x = mixArg(a, scope);
  const y = mixArg(b, scope);
  const p = x.pct ?? (y.pct === undefined ? 0.5 : 1 - y.pct);
  return space === 'in oklab' ? mixOklab(x.colour, y.colour, p) : mixSrgb(x.colour, y.colour, p);
}

/** Resolves a CSS colour expression in `scope`: hex, named black/white/transparent, rgb(), relative rgb and color-mix. */
export function evalColour(expr: string, scope: Scope): Colour {
  const e = expr.trim();
  if (e.startsWith('var(')) {
    const [name, fallback] = varArgs(e);
    const hit = lookup(name, scope);
    if (hit && hit.expr.trim() !== 'initial') return evalColour(hit.expr, hit.scope);
    if (fallback !== undefined) return evalColour(fallback, scope);
    throw new Error(`undefined colour ${name}`);
  }
  if (e === 'transparent') return { c: [0, 0, 0], a: 0 };
  if (e === 'white') return { c: [1, 1, 1], a: 1 };
  if (e === 'black') return { c: [0, 0, 0], a: 1 };
  if (/^#[0-9a-f]{6}$/i.test(e)) return { c: hex(e), a: 1 };
  if (/^#[0-9a-f]{3}$/i.test(e)) return { c: hex(e.replace(/[0-9a-f]/gi, '$&$&')), a: 1 };
  const fn = /^(rgba?|color-mix)\(([\s\S]*)\)$/.exec(e);
  if (fn?.[1] === 'color-mix') return evalMix(fn[2] ?? '', scope, e);
  if (fn?.[2] !== undefined) return evalRgbFunction(fn[2].trim(), scope);
  throw new Error(`unsupported colour: ${e}`);
}

/** Source-over of `top` onto `under`, result opaque. */
export function over(top: Colour, under: Colour): Colour {
  return { c: top.c.map((v, i) => v * top.a + (under.c[i] ?? 0) * (1 - top.a)) as unknown as Colour['c'], a: 1 };
}

export function minRatio(fg: Colour, backdrops: readonly Colour[]): number {
  return Math.min(...backdrops.map((b) => ratio(fg, b)));
}

export type Theme = 'dark' | 'light' | 'system-dark' | 'system-light';
export type Resolved = 'dark' | 'light';
export const THEMES: readonly Theme[] = ['dark', 'light', 'system-dark', 'system-light'];

export interface Combo {
  readonly palette: ThemeFamily;
  readonly theme: Theme;
  readonly resolved: Resolved;
  readonly label: string;
}

export function comboOf(palette: ThemeFamily, theme: Theme): Combo {
  return { palette, theme, resolved: theme.endsWith('light') ? 'light' : 'dark', label: `${palette}/${theme}` };
}

/** Every registered family × theme (explicit and system-following), in registry order. */
export const ALL_COMBOS: readonly Combo[] = THEME_FAMILY_IDS.flatMap((p) => THEMES.map((t) => comboOf(p, t)));

/** Root state: `platform` is the `data-platform` value Frosted chrome ON sets (`null` when off); `transparentWindow` marks a Linux window. */
export interface State {
  readonly platform: FrostPlatform | null;
  readonly transparentWindow: boolean;
  readonly chromeLevel: ChromeFrostLevel;
  readonly terminalLevel: TerminalFrostLevel;
  readonly reduceTransparency: boolean;
}

export const at = (
  chromeLevel: ChromeFrostLevel,
  terminalLevel: TerminalFrostLevel,
  reduceTransparency = false,
  platform: FrostPlatform = 'mac',
): State => ({ platform, transparentWindow: platform === 'linux', chromeLevel, terminalLevel, reduceTransparency });

/** Frosted chrome off: the pre-frost cascade. */
export const BASE: State = { platform: null, transparentWindow: false, chromeLevel: 'subtle', terminalLevel: 'off', reduceTransparency: false };

export type Region = 'chrome' | 'sheet' | 'card' | 'chat' | 'modal' | 'overlay' | 'sheet-popover';

export interface Tree {
  readonly scope: Scope;
  readonly layers: readonly Colour[];
}

/** The `<html>` element for a combo and state, carrying `inline` declarations when given. */
export function htmlEl(combo: Combo, state: State, inline?: readonly Decl[]): El {
  const attrs: Record<string, string> = { 'data-palette': combo.palette };
  if (!combo.theme.startsWith('system')) attrs['data-theme'] = combo.theme;
  if (state.platform) attrs[FROST_ATTR.platform] = state.platform;
  if (state.transparentWindow) attrs[FROST_ATTR.transparentWindow] = '';
  if (state.chromeLevel !== 'subtle') attrs[FROST_ATTR.chromeFrost] = state.chromeLevel;
  if (state.terminalLevel !== 'off') attrs[FROST_ATTR.terminalFrost] = state.terminalLevel;
  return { tag: 'html', root: true, attrs, inline };
}

/** The element path from html down to `region`, with the utility class each element paints in App.tsx, ShellSplit.tsx and ShellTabsBar.tsx. */
export function regionPath(combo: Combo, state: State, region: Region, content: SheetContent, inline?: readonly Decl[]): El[] {
  const path: El[] = [
    htmlEl(combo, state, inline),
    { tag: 'body', attrs: {} },
    { tag: 'div', attrs: { [FROST_ATTR.chromeRoot]: '' }, utility: [['background-color', 'var(--surface-chrome)']] },
  ];
  if (region === 'chat') path.push({ tag: 'div', attrs: { 'data-view': 'chat' } });
  if (region === 'modal') path.push({ tag: 'div', attrs: {}, classes: [MODAL_CLASSES.layer] });
  if (region === 'overlay') path.push({ tag: 'div', attrs: { [FROST_ATTR.overlay]: '' } });
  if (region === 'sheet' || region === 'card' || region === 'sheet-popover')
    path.push({ tag: 'main', attrs: { [FROST_ATTR.sheetContent]: content }, utility: [['background-color', 'var(--surface-sheet)']] });
  if (region === 'card') path.push({ tag: 'div', attrs: {}, utility: [['background-color', 'var(--surface-pane)']] });
  if (region === 'sheet-popover') path.push({ tag: 'div', attrs: { [FROST_ATTR.overlay]: '' } });
  return path;
}

/** The colour layers a `background` value paints, bottom first: a colour, under any single-colour `linear-gradient(c, c)` images. */
function backgroundLayers(expr: string, scope: Scope): Colour[] {
  return splitTop(expr, ',')
    .reverse()
    .map((layer) => {
      const gradient = /^linear-gradient\((.*)\)$/.exec(layer);
      if (!gradient) return evalColour(layer, scope);
      const stops = [...new Set(splitTop(gradient[1] ?? '', ','))];
      if (stops.length !== 1) throw new Error(`unsupported gradient: ${layer}`);
      return evalColour(stops[0] as string, scope);
    });
}

export const envOf = (combo: Combo, state: State): Env => ({ light: combo.theme === 'system-light', reduceTransparency: state.reduceTransparency });

const treeCache = new Map<string, Tree>();

/** Resolved scope of `region` and the background each ancestor-or-self paints, html first; `inline` is the html style. */
export function tree(combo: Combo, state: State, region: Region, content: SheetContent = 'shell', inline?: readonly Decl[]): Tree {
  const key = JSON.stringify([combo.label, state, region, content, inline ?? null]);
  const cached = treeCache.get(key);
  if (cached) return cached;
  const env = envOf(combo, state);
  const rules = allRules();
  const path = regionPath(combo, state, region, content, inline);
  let scope: Scope | undefined;
  const layers: Colour[] = [];
  path.forEach((_, i) => {
    const decls = cascade(rules, path.slice(0, i + 1), env);
    scope = { decls, parent: scope };
    const paint = decls.get('background-color') ?? decls.get('background');
    if (paint !== undefined) layers.push(...backgroundLayers(paint, scope as Scope));
  });
  const built = { scope: scope as Scope, layers };
  treeCache.set(key, built);
  return built;
}

export function token(t: Tree, name: string): Colour {
  return evalColour(`var(${name})`, t.scope);
}

const grey = (i: number, lo: number, hi: number): Colour => {
  const v = lo + ((hi - lo) * i) / 17;
  return { c: [v, v, v], a: 1 };
};
/** Full black-to-white grey sweep; contrast is not monotonic in the backdrop, so the ends alone are not enough. */
export const ENVELOPE: readonly Colour[] = Array.from({ length: 18 }, (_, i) => grey(i, 0, 1));
/** A wash below 0.6 alpha (Strong) is held over the backdrops a dark (resp. light) vibrancy material can paint. */
export const ENVELOPE_DARK: readonly Colour[] = Array.from({ length: 18 }, (_, i) => grey(i, 0, 0.35));
export const ENVELOPE_LIGHT: readonly Colour[] = Array.from({ length: 18 }, (_, i) => grey(i, 0.65, 1));
export const [ENVELOPE_LO, ENVELOPE_HI] = REFERENCE_MATERIALS.dark;

export function envelopeFor(t: Tree): readonly Colour[] {
  const alpha = lookup('--chrome-glass-alpha', t.scope);
  if (!alpha || Number(alpha.expr) >= 0.6) return ENVELOPE;
  const solid = evalColour('var(--chrome-solid)', t.scope);
  return solid.c[0] + solid.c[1] + solid.c[2] < 1.5 ? ENVELOPE_DARK : ENVELOPE_LIGHT;
}

/** The region's painted layers flattened over every envelope backdrop: the opaque surfaces text sits on. */
export function composites(t: Tree): Colour[] {
  return envelopeFor(t).map((m) => t.layers.reduce((acc, layer) => over(layer, acc), m));
}

export function compositeAlpha(t: Tree): number {
  return 1 - t.layers.reduce((keep, layer) => keep * (1 - layer.a), 1);
}

/** Per-channel max of |composite over white − composite over black|, in 0..255. */
export function visibleEffect(t: Tree): number {
  const flat = (m: Colour): Colour => t.layers.reduce((acc, layer) => over(layer, acc), m);
  const lo = flat(ENVELOPE[0] as Colour);
  const hi = flat(ENVELOPE[ENVELOPE.length - 1] as Colour);
  return Math.max(...hi.c.map((v, i) => Math.abs(v - (lo.c[i] ?? 0)))) * 255;
}

/** The region's composites with the fill `fill` (a token name) painted on top. */
export function chip(t: Tree, fill: string): Colour[] {
  return composites(t).map((c) => over(token(t, fill), c));
}
