/**
 * Pure helpers shared by the parser, the renderer and the persistence layer.
 * No Obsidian or DOM dependency here: everything is unit-testable as-is.
 */

import {
  type BarSourceMode,
  type HistoryView,
  type PluginSettings,
  type ResolvedBarOptions,
  type TimeRange,
  isAnimationMode,
  isBarSourceMode,
  isHistoryView,
  isTimeRange,
} from './types';

/**
 * Current LOCAL calendar day as an ISO date string (`YYYY-MM-DD`).
 * The daily reset is promised per local day, so UTC must not be used:
 * `toISOString()` would roll the day over at 01:00/02:00 local time
 * for UTC+1/+2 users instead of local midnight.
 */
export function todayISO(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Parse a string into an integer, returning `undefined` instead of `NaN`
 * when the input is missing or not numeric.
 */
export function parseIntSafe(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Remove one pair of matching surrounding quotes (`"` or `'`) if present.
 * Users naturally write `legend: "..."` although quotes are not required.
 */
export function stripQuotes(value: string): string {
  const trimmed = value.trim();
  const first = trimmed.charAt(0);
  const last = trimmed.charAt(trimmed.length - 1);
  const isQuoted =
    trimmed.length >= 2 && (first === '"' || first === "'") && first === last;
  return isQuoted ? trimmed.slice(1, -1) : trimmed;
}

/** Clamp a progress value into the `[0, total]` range (safe for `total <= 0`). */
export function clampToTotal(progress: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.min(total, Math.max(0, progress));
}

/** Percentage of the bar to fill, always within `[0, 100]` (safe for `total <= 0`).
 * Rounded to two decimals to avoid IEEE-754 noise such as `7.000000000001%`. */
export function percentOf(progress: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  const raw = (progress / total) * 100;
  return Math.min(100, Math.max(0, Math.round(raw * 100) / 100));
}

/**
 * Next progress after a click: advance by `increment`, clamped to the
 * total. Clicking a full bar must NOT silently reset it to zero — that
 * destroyed a day of progress on a stray verification click (UX audit
 * PERF-PROGRESS-BACKWARD). Resetting stays an explicit gesture.
 */
export function nextProgressAfterClick(
  progress: number,
  increment: number,
  total: number
): number {
  return clampToTotal(progress + increment, total);
}

/**
 * Replace `{term}` placeholders in a legend template.
 * Every occurrence is replaced (the legacy implementation only replaced the
 * first one, which broke legends mentioning the placeholder twice).
 */
export function applyLegendTemplate(
  legend: string,
  current: number,
  total: number,
  terms: { progressTerm: string; totalTerm: string }
): string {
  return legend
    .split(`{${terms.progressTerm}}`)
    .join(current.toFixed(0))
    .split(`{${terms.totalTerm}}`)
    .join(`${total}`)
    .split('{percent}')
    .join(`${Math.round(percentOf(current, total))}`);
}

/**
 * Split a raw code-block body into `key -> rawValue` pairs.
 *
 * Improvements over the legacy parser:
 * - commas and newlines both separate options (as before),
 * - values containing colons (e.g. `legend: Time 12:30`) are preserved,
 *   because only the *first* colon separates key from value,
 * - surrounding quotes are stripped from values.
 */
export function parseBarSource(source: string): Record<string, string> {
  const params = source.split(/[\n,]+/);
  const result: Record<string, string> = {};

  for (const param of params) {
    const trimmedParam = param.trim();
    if (trimmedParam === '') {
      continue;
    }
    const separatorIndex = trimmedParam.indexOf(':');
    // A line without ":" carries no usable key/value pair - skip it silently.
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmedParam.slice(0, separatorIndex).trim();
    const value = stripQuotes(trimmedParam.slice(separatorIndex + 1));
    if (key !== '') {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Strip characters that are unsafe in a memory key from a bar name.
 * Letters, digits, `-` and `_` survive: stripping digits used to merge
 * distinct bars (`Water1` and `Water2` both became `Water` and shared
 * one progress entry — UX audit FLOW-PERSISTENCE.unnamed-bar).
 * Returns an empty string when nothing usable remains.
 */
export function sanitizeBarName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '');
}

/** Deterministic-in-tests factory for fallback bar identifiers. */
export type IdGenerator = () => string;

/**
 * Stable fallback identifier derived from the block source: the same
 * unnamed block must resolve to the same persistence key on every
 * render (a random suffix silently lost progress between re-renders).
 * FNV-1a hash, rendered as short base36 — collision-resistant enough
 * for per-note bar identity, and identical inputs always match.
 */
export function fallbackIdForSource(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `bar-${hash.toString(36)}`;
}

/**
 * Pure CSS-color sanity check for code-block values (no DOM available in
 * this layer): hex, rgb()/rgba()/hsl()/hsla() functional notation, or a
 * known CSS named color. Previously `color: notacolor` silently
 * rendered a transparent fill with no warning.
 */
const NAMED_CSS_COLORS: ReadonlySet<string> = new Set([
  'black',
  'silver',
  'gray',
  'grey',
  'white',
  'maroon',
  'red',
  'purple',
  'fuchsia',
  'green',
  'lime',
  'olive',
  'yellow',
  'navy',
  'blue',
  'teal',
  'aqua',
  'orange',
  'pink',
  'brown',
  'cyan',
  'magenta',
  'gold',
  'violet',
  'indigo',
  'transparent',
  'currentcolor',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
]);

export function isValidCssColor(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === '') return false;
  if (NAMED_CSS_COLORS.has(v)) return true;
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)) return true;
  return /^(?:rgb|rgba|hsl|hsla)\((?:[^()]|\([^()]*\))*\)$/.test(v);
}

/**
 * Resolve raw code-block options against plugin settings.
 *
 * @param source raw body of a ```progress-bar``` code block
 * @param settings current global plugin settings (used as fallbacks)
 * @param generateId injected so tests can be deterministic
 */
const KNOWN_OPTION_KEYS: ReadonlySet<string> = new Set([
  'name',
  'initialProgress',
  'total',
  'color',
  'backgroundColor',
  'increment',
  'width',
  'height',
  'legend',
  'animation',
  'transitionDuration',
  'legendFontSize',
  'source',
  'timeRange',
  'start',
  'end',
  'property',
  'taskFilter',
  'startDate',
  'deadline',
  'graceDays',
  'historyView',
  'colorDark',
  'backgroundColorDark',
]);

export function resolveBarOptions(
  source: string,
  settings: PluginSettings,
  generateId?: IdGenerator
): ResolvedBarOptions {
  const raw = parseBarSource(source);
  const warnings: string[] = [];

  for (const key of Object.keys(raw)) {
    if (!KNOWN_OPTION_KEYS.has(key)) {
      warnings.push(`unknown option "${key}"`);
    }
  }

  const rawName = raw['name'];
  const sanitizedName = rawName !== undefined ? sanitizeBarName(rawName) : '';

  const parsedAnimationCandidate = raw['animation'];
  const parsedAnimation =
    parsedAnimationCandidate !== undefined &&
    isAnimationMode(parsedAnimationCandidate)
      ? parsedAnimationCandidate
      : undefined;
  if (parsedAnimationCandidate !== undefined && parsedAnimation === undefined) {
    warnings.push(`invalid animation "${parsedAnimationCandidate}"`);
  }

  // Numeric options are validated: a non-positive total/increment or a
  // non-numeric value previously rendered a dead 0% bar labelled "0/0"
  // with no explanation. Fall back to the default AND say so in `warnings`.
  const positiveOr = (key: string, fallback: number, label: string): number => {
    const rawValue = raw[key];
    if (rawValue === undefined) {
      return fallback;
    }
    const parsed = parseIntSafe(rawValue);
    if (parsed === undefined || parsed <= 0) {
      warnings.push(`invalid ${label} "${rawValue}"`);
      return fallback;
    }
    return parsed;
  };

  const rawInitial = parseIntSafe(raw['initialProgress']);
  if (raw['initialProgress'] !== undefined && rawInitial === undefined) {
    warnings.push(`invalid initialProgress "${raw['initialProgress']}"`);
  }

  const total = positiveOr('total', settings.total, 'total');
  const increment = positiveOr('increment', 10, 'increment');
  const legend = raw['legend'] ?? '';

  // Unnamed fallback identity is semantic (legend + total + increment),
  // not the whole source text: recoloring or reformatting the block
  // keeps the same persistence key. Editing legend/total still re-keys
  // (documented tradeoff; naming the bar is the durable identity).
  const resolvedName =
    sanitizedName !== ''
      ? sanitizedName
      : (generateId?.() ??
        fallbackIdForSource(`${legend}|${total}|${increment}`));

  const colorOr = (key: string, fallback: string): string => {
    const rawValue = raw[key];
    if (rawValue === undefined) {
      return fallback;
    }
    if (!isValidCssColor(rawValue)) {
      warnings.push(`invalid ${key} "${rawValue}"`);
      return fallback;
    }
    return rawValue;
  };

  // --- SOTA semantics: source mode, pace window, history -----------------
  const enumOr = <T extends string>(
    key: string,
    guard: (value: string) => value is T,
    fallback: T
  ): T => {
    const candidate = raw[key];
    if (candidate === undefined) {
      return fallback;
    }
    if (!guard(candidate)) {
      warnings.push(`invalid ${key} "${candidate}"`);
      return fallback;
    }
    return candidate;
  };

  const dateOr = (key: string): string => {
    const candidate = raw[key];
    if (candidate === undefined || candidate === '') {
      return '';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
      warnings.push(`invalid ${key} "${candidate}" (expected YYYY-MM-DD)`);
      return '';
    }
    return candidate;
  };

  const sourceMode: BarSourceMode = enumOr('source', isBarSourceMode, 'manual');
  const timeRange: TimeRange = enumOr('timeRange', isTimeRange, 'day');
  const historyView: HistoryView = enumOr(
    'historyView',
    isHistoryView,
    settings.historyView
  );

  const graceRaw = raw['graceDays'];
  const graceParsed =
    graceRaw === undefined ? undefined : parseIntSafe(graceRaw);
  let graceDays = settings.graceDays;
  if (graceRaw !== undefined) {
    if (graceParsed === undefined || graceParsed < 0) {
      warnings.push(`invalid graceDays "${graceRaw}"`);
    } else {
      graceDays = graceParsed;
    }
  }

  const customStart = dateOr('start');
  const customEnd = dateOr('end');
  if (
    sourceMode === 'time' &&
    timeRange === 'custom' &&
    (customStart === '' || customEnd === '')
  ) {
    warnings.push('timeRange custom needs start and end (YYYY-MM-DD)');
  }
  if (sourceMode === 'property' && (raw['property'] ?? '') === '') {
    warnings.push('source property needs a property key');
  }

  return {
    initialProgress: Math.max(0, rawInitial ?? 0),
    total,
    color: colorOr('color', settings.barColor),
    backgroundColor: colorOr('backgroundColor', settings.backgroundColor),
    increment,
    width: raw['width'] ?? '100%',
    height: raw['height'] ?? '30px',
    legend,
    animation: parsedAnimation ?? settings.animation,
    transitionDuration:
      raw['transitionDuration'] ?? settings.transitionDuration,
    legendFontSize: raw['legendFontSize'] ?? settings.legendFontSize,
    name: resolvedName,
    sourceMode,
    timeRange,
    customStart,
    customEnd,
    propertyName: raw['property'] ?? '',
    taskFilter: raw['taskFilter'] ?? '',
    startDate: dateOr('startDate'),
    deadline: dateOr('deadline'),
    graceDays,
    historyView,
    colorDark: raw['colorDark'] ?? '',
    backgroundColorDark: raw['backgroundColorDark'] ?? '',
    warnings,
  };
}

// ---------------------------------------------------------------------------
// SOTA pure helpers: derived values, history, pace, groups
// ---------------------------------------------------------------------------

/** Local midnight at the start of the given date's day. */
function localStartOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * Elapsed fraction in [0, 1] of a time window at `now` (local calendar):
 * day = since local midnight, week = since local Monday, month, year,
 * custom = between two YYYY-MM-DD dates (invalid window = 0).
 */
export function timeFraction(
  range: TimeRange,
  now: Date,
  customStart = '',
  customEnd = ''
): number {
  const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
  const dayMs = 24 * 60 * 60 * 1000;
  switch (range) {
    case 'day':
      return clamp01((now.getTime() - localStartOfDay(now).getTime()) / dayMs);
    case 'week': {
      const mondayOffset = (now.getDay() + 6) % 7; // Monday = 0
      const start = addDays(localStartOfDay(now), -mondayOffset);
      return clamp01((now.getTime() - start.getTime()) / (7 * dayMs));
    }
    case 'month': {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      const msInMonth =
        new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() -
        start.getTime();
      return clamp01((now.getTime() - start.getTime()) / msInMonth);
    }
    case 'year': {
      const start = new Date(now.getFullYear(), 0, 1);
      const msInYear =
        new Date(now.getFullYear() + 1, 0, 1).getTime() - start.getTime();
      return clamp01((now.getTime() - start.getTime()) / msInYear);
    }
    case 'custom': {
      const start = Date.parse(`${customStart}T00:00:00`);
      const end = Date.parse(`${customEnd}T00:00:00`);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        return 0;
      }
      return clamp01((now.getTime() - start) / (end - start));
    }
  }
}

/**
 * Count markdown checkboxes in note content. `filter` (case-insensitive
 * substring) restricts to lines containing it, e.g. one heading's tasks.
 */
export function countTasks(
  content: string,
  filter = ''
): { done: number; total: number } {
  const needle = filter.trim().toLowerCase();
  let done = 0;
  let total = 0;
  for (const line of content.split('\n')) {
    const match = /^\s*[-*+] \[([ xX])\]/.exec(line);
    if (match === null) {
      continue;
    }
    if (needle !== '' && !line.toLowerCase().includes(needle)) {
      continue;
    }
    total += 1;
    if (match[1] !== ' ') {
      done += 1;
    }
  }
  return { done, total };
}

/** Hard cap on recorded days per bar (one entry per day, ~1 year). */
export const MAX_HISTORY_DAYS = 366;

/**
 * Return a new history record with `date -> value`, keeping only the
 * most recent {@link MAX_HISTORY_DAYS} days. Pure: inputs untouched.
 */
export function recordHistoryValue(
  history: Record<string, number>,
  date: string,
  value: number
): Record<string, number> {
  const next: Record<string, number> = { ...history, [date]: value };
  const keys = Object.keys(next).sort();
  if (keys.length <= MAX_HISTORY_DAYS) {
    return next;
  }
  const pruned: Record<string, number> = {};
  for (const key of keys.slice(keys.length - MAX_HISTORY_DAYS)) {
    const v = next[key];
    if (v !== undefined) {
      pruned[key] = v;
    }
  }
  return pruned;
}

/**
 * Current streak: consecutive days ending at `todayISOValue` (or the
 * latest recorded day within grace) with value > 0, tolerating up to
 * `graceDays` missing/zero days in total (forgiveness semantics).
 */
export function streakWithGrace(
  history: Record<string, number>,
  todayISOValue: string,
  graceDays: number
): number {
  const [y, m, d] = todayISOValue.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return 0;
  }
  let cursor = new Date(y, m - 1, d);
  let streak = 0;
  let misses = 0;
  for (let i = 0; i < MAX_HISTORY_DAYS; i++) {
    const key = todayISO(cursor);
    const value = history[key];
    if (value !== undefined && value > 0) {
      streak += 1;
    } else if (i === 0) {
      // Today not recorded yet: the streak may still end yesterday.
      cursor = addDays(cursor, -1);
      continue;
    } else if (streak > 0) {
      misses += 1;
      if (misses > graceDays) {
        break;
      }
    } else {
      break;
    }
    cursor = addDays(cursor, -1);
  }
  return streak;
}

/** Expected progress fraction by `now` inside [startDate, deadline]. */
export function paceFraction(
  startDate: string,
  deadline: string,
  now: Date
): number | null {
  const start = Date.parse(`${startDate}T00:00:00`);
  const end = Date.parse(`${deadline}T00:00:00`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }
  return Math.min(1, Math.max(0, (now.getTime() - start) / (end - start)));
}

/** Human pace label comparing actual vs expected fraction. */
export function paceLabel(actual: number, expected: number | null): string {
  if (expected === null) {
    return '';
  }
  const diff = Math.round((actual - expected) * 100);
  if (diff > 0) {
    return `ahead by ${diff}%`;
  }
  if (diff < 0) {
    return `behind by ${-diff}%`;
  }
  return 'on pace';
}

/** One segment of a ```progress-bars group block, resolved. */
export interface BarGroup {
  title: string;
  /** 'asc' | 'desc' | '' (source order) — sorts by initial percent. */
  sort: string;
  bars: ResolvedBarOptions[];
}

/**
 * Parse a plural group block: segments separated by a line containing
 * only `---`. The first segment may carry `title:`/`sort:` group keys;
 * every other segment is one bar (the first segment is a bar too when
 * it has no group keys). Bars are sorted by initial percent on request.
 */
export function parseBarGroup(
  source: string,
  settings: PluginSettings
): BarGroup {
  const segments = source
    .split(/^\s*---\s*$/m)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  let title = '';
  let sort = '';
  const barSources: string[] = [];
  for (const [index, segment] of segments.entries()) {
    const raw = parseBarSource(segment);
    const hasGroupKeys = 'title' in raw || 'sort' in raw;
    if (index === 0 && hasGroupKeys) {
      title = raw['title'] ?? '';
      sort = raw['sort'] ?? '';
      const rest = segment
        .split('\n')
        .filter((line) => !/^\s*(title|sort)\s*:/.test(line))
        .join('\n')
        .trim();
      if (rest !== '') {
        barSources.push(rest);
      }
      continue;
    }
    barSources.push(segment);
  }
  const bars = barSources.map((s) => resolveBarOptions(s, settings));
  if (sort === 'desc' || sort === 'asc') {
    const pct = (b: ResolvedBarOptions): number =>
      percentOf(b.initialProgress, b.total);
    bars.sort((a, b) => (sort === 'desc' ? pct(b) - pct(a) : pct(a) - pct(b)));
  }
  return { title, sort, bars };
}

/** Build a complete ```progress-bar block (insert command + form modal). */
export function buildBarBlock(options: {
  name: string;
  total: number;
  increment: number;
  legend: string;
  color?: string;
  animation?: string;
}): string {
  const lines = [
    '```progress-bar',
    `name: ${options.name}`,
    'initialProgress: 0',
    `total: ${options.total}`,
    ...(options.color ? [`color: ${options.color}`] : []),
    `increment: ${options.increment}`,
    `legend: ${options.legend}`,
    ...(options.animation ? [`animation: ${options.animation}`] : []),
    '```',
    '',
  ];
  return lines.join('\n');
}
