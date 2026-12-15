/**
 * Pure helpers shared by the parser, the renderer and the persistence layer.
 * No Obsidian or DOM dependency here: everything is unit-testable as-is.
 */

import {
  type BarCadence,
  type BarSourceMode,
  type HistoryView,
  type PluginSettings,
  type ResolvedBarOptions,
  type TimeRange,
  isAnimationMode,
  isBarCadence,
  isBarSourceMode,
  isHistoryView,
  isTimeRange,
  isValidCssColor,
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
  terms: { progressTerm: string; totalTerm: string },
  /** Completion percent override (inverted goals count up toward 100). */
  percentOverride?: number
): string {
  return legend
    .split(`{${terms.progressTerm}}`)
    .join(current.toFixed(0))
    .split(`{${terms.totalTerm}}`)
    .join(`${total}`)
    .split('{percent}')
    .join(`${Math.round(percentOverride ?? percentOf(current, total))}`);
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
  // Split on commas/newlines OUTSIDE quotes, so a quoted legend may
  // contain commas (`legend: "Water, daily"` stays intact). Quote
  // characters are kept here and stripped per-value below.
  const fragments: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (const ch of source) {
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      // A quote only opens a quoted value at value-start (fragment
      // start or right after the key colon): apostrophes inside free
      // text ("don't forget") are literal, never quote state — an
      // unmatched apostrophe must not swallow following options.
      const soFar = current.trim();
      if (soFar === '' || soFar.endsWith(':')) {
        quote = ch;
      }
      current += ch;
    } else if (ch === ',' || ch === '\n') {
      fragments.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fragments.push(current);

  const result: Record<string, string> = {};
  let previousKey: string | undefined;
  for (const param of fragments) {
    const trimmedParam = param.trim();
    if (trimmedParam === '') {
      continue;
    }
    const separatorIndex = trimmedParam.indexOf(':');
    // A fragment without ":" is normally skipped silently — except
    // valueMap continuations (`ok=2` fragments of a comma list),
    // which belong to the previous valueMap value (dialectic R3 B).
    if (separatorIndex === -1) {
      if (previousKey === 'valueMap') {
        result['valueMap'] = `${result['valueMap'] ?? ''},${trimmedParam}`;
      }
      continue;
    }
    const key = trimmedParam.slice(0, separatorIndex).trim();
    const value = stripQuotes(trimmedParam.slice(separatorIndex + 1));
    if (key !== '') {
      result[key] = value;
      previousKey = key;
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

// isValidCssColor lives in types.ts (shared with settings
// normalization) and is re-exported here for existing importers.
export { isValidCssColor } from './types';

/**
 * Resolve raw code-block options against plugin settings.
 *
 * @param source raw body of a ```progress-bar``` code block
 * @param settings current global plugin settings (used as fallbacks)
 * @param generateId injected so tests can be deterministic
 */
/** Levenshtein distance (small inputs: option names only). */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[] = Array.from({ length: cols }, (_, j) => j);
  for (let i = 1; i < rows; i++) {
    let prev = dp[0] ?? 0;
    dp[0] = i;
    for (let j = 1; j < cols; j++) {
      const current = dp[j] ?? 0;
      const substitution = prev + (a[i - 1] === b[j - 1] ? 0 : 1);
      dp[j] = Math.min((dp[j] ?? 0) + 1, (dp[j - 1] ?? 0) + 1, substitution);
      prev = current;
    }
  }
  return dp[cols - 1] ?? 0;
}

/** Closest known option key within edit distance 2 (typo suggestions). */
function closestKnownKey(key: string): string | undefined {
  let best: string | undefined;
  let bestDistance = 3; // accept <= 2
  for (const known of KNOWN_OPTION_KEYS) {
    const d = editDistance(key.toLowerCase(), known);
    if (d < bestDistance) {
      bestDistance = d;
      best = known;
    }
  }
  return best;
}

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
  'cadence',
  'invert',
  'targetNote',
  'writeTo',
  'doneChars',
  'valueMap',
  'minimum',
  'statusTo',
  'statusRules',
  'tagFilter',
  'tableRowKey',
  'id',
  'from',
  'to',
  'periods',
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
      const suggestion = closestKnownKey(key);
      warnings.push(
        suggestion === undefined
          ? `unknown option "${key}"`
          : `unknown option "${key}" (did you mean "${suggestion}"?)`
      );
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

  // Dark pairs: empty means "reuse the light color" — an invalid
  // non-empty value warns and falls back to that same meaning (M3).
  const darkColorOr = (key: string): string => {
    const rawValue = raw[key];
    if (rawValue === undefined || rawValue === '') {
      return '';
    }
    if (!isValidCssColor(rawValue)) {
      warnings.push(`invalid ${key} "${rawValue}"`);
      return '';
    }
    return rawValue;
  };

  const lengthOr = (key: string, fallback: string): string => {
    const rawValue = raw[key];
    if (rawValue === undefined) {
      return fallback;
    }
    if (
      !/^\d+(?:\.\d+)?(?:px|em|rem|%|vw|vh)$/i.test(rawValue) &&
      rawValue !== 'auto'
    ) {
      warnings.push(`invalid ${key} "${rawValue}"`);
      return fallback;
    }
    return rawValue;
  };

  const durationOr = (key: string, fallback: string): string => {
    const rawValue = raw[key];
    if (rawValue === undefined) {
      return fallback;
    }
    if (!/^\d+(?:\.\d+)?(?:ms|s)$/.test(rawValue)) {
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
  const cadence: BarCadence = enumOr('cadence', isBarCadence, 'daily');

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

  const boolOr = (key: string): boolean => {
    const candidate = raw[key];
    if (candidate === undefined || candidate === 'false') {
      return false;
    }
    if (candidate === 'true') {
      return true;
    }
    warnings.push(`invalid ${key} "${candidate}" (expected true or false)`);
    return false;
  };
  const invert = boolOr('invert');
  const minimum = boolOr('minimum');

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
  const statusRulesRawValue = raw['statusRules'] ?? '';
  if (statusRulesRawValue !== '' && !hasValidStatusRule(statusRulesRawValue)) {
    warnings.push(
      `invalid statusRules "${statusRulesRawValue}" (expected "100:Done,50:Started")`
    );
  }

  return {
    initialProgress: Math.max(0, rawInitial ?? 0),
    total,
    color: colorOr('color', settings.barColor),
    backgroundColor: colorOr('backgroundColor', settings.backgroundColor),
    increment,
    width: lengthOr('width', '100%'),
    height: lengthOr('height', '30px'),
    legend,
    animation: parsedAnimation ?? settings.animation,
    transitionDuration: durationOr(
      'transitionDuration',
      settings.transitionDuration
    ),
    legendFontSize: lengthOr('legendFontSize', settings.legendFontSize),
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
    colorDark: darkColorOr('colorDark'),
    backgroundColorDark: darkColorOr('backgroundColorDark'),
    cadence,
    invert,
    targetNote: raw['targetNote'] ?? '',
    writeProgressTo: raw['writeTo'] ?? '',
    statusTo: raw['statusTo'] ?? '',
    statusRulesRaw: raw['statusRules'] ?? '',
    tagFilter: raw['tagFilter'] ?? '',
    tableRowKey: raw['tableRowKey'] ?? '',
    doneChars: raw['doneChars'] ?? 'xX',
    valueMapRaw: raw['valueMap'] ?? '',
    minimum,
    id: sanitizeBarName(raw['id'] ?? ''),
    lifeFrom: dateOr('from'),
    lifeTo: dateOr('to'),
    periodsRaw: raw['periods'] ?? '',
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
  switch (range) {
    case 'day': {
      // Actual local day length (23/25h on DST transitions), not 24h.
      const start = localStartOfDay(now);
      const end = addDays(start, 1);
      return clamp01(
        (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())
      );
    }
    case 'week': {
      const mondayOffset = (now.getDay() + 6) % 7; // Monday = 0
      const start = addDays(localStartOfDay(now), -mondayOffset);
      const end = addDays(start, 7);
      return clamp01(
        (now.getTime() - start.getTime()) / (end.getTime() - start.getTime())
      );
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
  filter = '',
  /** Characters (besides space) counting as done; default x/X. */
  doneChars = 'xX'
): { done: number; total: number } {
  const needle = filter.trim().toLowerCase();
  const doneSet = new Set(doneChars.split(''));
  let done = 0;
  let total = 0;
  for (const line of content.split('\n')) {
    const match = /^\s*[-*+] \[(.)\]/.exec(line);
    if (match === null) {
      continue;
    }
    if (needle !== '' && !line.toLowerCase().includes(needle)) {
      continue;
    }
    total += 1;
    if (match[1] !== undefined && match[1] !== ' ' && doneSet.has(match[1])) {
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
export interface VacationRange {
  start: string;
  end: string;
}

/** Parse "YYYY-MM-DD:YYYY-MM-DD,..." vacation windows (invalid ignored). */
export function parseVacationRanges(raw: string): VacationRange[] {
  const ranges: VacationRange[] = [];
  for (const part of raw.split(',')) {
    const match = /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(
      part
    );
    if (
      match?.[1] !== undefined &&
      match[2] !== undefined &&
      match[1] <= match[2]
    ) {
      ranges.push({ start: match[1], end: match[2] });
    }
  }
  return ranges;
}

/** True when `dateISO` falls inside any vacation window (inclusive). */
export function isVacationDay(
  dateISO: string,
  ranges: readonly VacationRange[]
): boolean {
  return ranges.some((r) => dateISO >= r.start && dateISO <= r.end);
}

/** One labelled life period from a `periods:` handover list. */
export interface LifePeriod {
  date: string;
  label: string;
}

/** Parse "YYYY-MM-DD:Label,YYYY-MM-DD:Label" handovers (sorted). */
export function parseLifePeriods(raw: string): LifePeriod[] {
  const periods: LifePeriod[] = [];
  for (const part of raw.split(',')) {
    const match = /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(.+?)\s*$/.exec(part);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      periods.push({ date: match[1], label: match[2] });
    }
  }
  periods.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return periods;
}

/** Label of the period in force on `dateISO` ('' before the first). */
export function periodLabelOn(
  dateISO: string,
  periods: readonly LifePeriod[]
): string {
  let label = '';
  for (const period of periods) {
    if (dateISO >= period.date) {
      label = period.label;
    }
  }
  return label;
}

/** True when `dateISO` falls outside the bar's [from, to] life range. */
export function isOutsideLife(
  dateISO: string,
  from: string,
  to: string
): boolean {
  return (from !== '' && dateISO < from) || (to !== '' && dateISO > to);
}

export function streakWithGrace(
  history: Record<string, number>,
  todayISOValue: string,
  graceDays: number,
  /** Day step between keys (1 daily, 7 weekly cadence). */
  stepDays = 1,
  /** Inverted goals: a day counts when value < total (progress made). */
  invert = false,
  total?: number,
  /** Global vacation windows: those days are neutral (skip, no grace spent). */
  vacations: readonly VacationRange[] = [],
  /** Life range: days before `from` stop the walk; days after `to` skip. */
  life?: { from: string; to: string },
  /** Prospective per-day definitions (definition in force that day). */
  definitions?: Record<string, { total?: number; invert?: boolean }>
): number {
  const [y, m, d] = todayISOValue.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return 0;
  }
  let cursor = new Date(y, m - 1, d);
  let streak = 0;
  let misses = 0;
  const limit = Math.floor(MAX_HISTORY_DAYS / stepDays);
  for (let i = 0; i < limit; i++) {
    const key = todayISO(cursor);
    const value = history[key];
    if (life !== undefined && isOutsideLife(key, life.from, life.to)) {
      if (life.from !== '' && key < life.from) {
        break; // before the bar's life began: streak cannot extend
      }
      cursor = addDays(cursor, -stepDays);
      continue;
    }
    const dayDef = definitions?.[key];
    const dayInvert = dayDef?.invert ?? invert;
    const dayTotal = dayDef?.total ?? total;
    const active =
      value !== undefined &&
      (dayInvert
        ? dayTotal !== undefined
          ? value < dayTotal
          : value === 0
        : value > 0);
    const weekEnd = todayISO(addDays(cursor, stepDays - 1));
    const onVacation =
      isVacationDay(key, vacations) ||
      (stepDays > 1 &&
        vacations.some((r) => key <= r.end && weekEnd >= r.start));
    if (value === -1 || onVacation) {
      // Paused/vacation day: neither counts nor consumes grace.
    } else if (active) {
      streak += 1;
    } else if (i === 0) {
      // Today not recorded yet: the streak may still end yesterday.
      cursor = addDays(cursor, -stepDays);
      continue;
    } else if (streak > 0) {
      misses += 1;
      if (misses > graceDays) {
        break;
      }
    } else {
      break;
    }
    cursor = addDays(cursor, -stepDays);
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
  /** Optional stable id (rename-proof identity). */
  id?: string;
}): string {
  const cleanId = sanitizeBarName(options.id ?? '');
  const lines = [
    '```progress-bar',
    `name: ${options.name}`,
    ...(cleanId !== '' ? [`id: ${cleanId}`] : []),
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

/** Monday ISO key of the week containing `dateISO` (weekly cadence). */
export function weekKeyOf(dateISO: string): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return dateISO;
  }
  const date = new Date(y, m - 1, d);
  const mondayOffset = (date.getDay() + 6) % 7;
  return todayISO(addDays(date, -mondayOffset));
}

/** Mean of recorded (>=0) values in the `windowSteps` ending at offset. */
function windowMean(
  history: Record<string, number>,
  endOffset: number,
  windowSteps: number,
  todayISOValue: string,
  stepDays = 1
): number | undefined {
  const [y, m, d] = todayISOValue.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return undefined;
  }
  const base = new Date(y, m - 1, d);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < windowSteps; i++) {
    const value = history[todayISO(addDays(base, -(endOffset + i) * stepDays))];
    if (value !== undefined && value >= 0) {
      sum += value;
      count += 1;
    }
  }
  return count === 0 ? undefined : sum / count;
}

/**
 * Momentum in percentage points: mean of the last `windowDays` vs the
 * previous window, as a share of `total` (e.g. +5 means gaining).
 */
export function trendDelta(
  history: Record<string, number>,
  todayISOValue: string,
  windowSteps: number,
  total: number,
  stepDays = 1
): number {
  if (total <= 0 || windowSteps <= 0) {
    return 0;
  }
  const current = windowMean(history, 0, windowSteps, todayISOValue, stepDays);
  const previous = windowMean(
    history,
    windowSteps,
    windowSteps,
    todayISOValue,
    stepDays
  );
  if (current === undefined || previous === undefined) {
    return 0;
  }
  return Math.round(((current - previous) / total) * 100);
}

/**
 * Projected completion date from the recent daily gain rate
 * (last 14 recorded days), or '' when no positive rate is measurable.
 */
export function projectedEtaDate(
  history: Record<string, number>,
  todayISOValue: string,
  current: number,
  total: number
): string {
  if (current >= total) {
    return todayISOValue;
  }
  const [y, m, d] = todayISOValue.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) {
    return '';
  }
  const base = new Date(y, m - 1, d);
  const days: { date: Date; value: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const date = addDays(base, -i);
    const value = history[todayISO(date)];
    if (value !== undefined && value >= 0) {
      days.push({ date, value });
    }
  }
  if (days.length < 2) {
    return '';
  }
  const first = days[0];
  const last = days[days.length - 1];
  if (first === undefined || last === undefined) {
    return '';
  }
  const spanDays =
    (last.date.getTime() - first.date.getTime()) / (24 * 60 * 60 * 1000);
  if (spanDays <= 0) {
    return '';
  }
  const rate = (last.value - first.value) / spanDays;
  if (rate <= 0) {
    return '';
  }
  const daysNeeded = Math.ceil((total - current) / rate);
  return todayISO(addDays(base, daysNeeded));
}

/** Amount still needed per day to reach `total` by `deadline` ('' if none). */
export function dailyNeeded(
  current: number,
  total: number,
  deadline: string,
  todayISOValue: string
): string {
  const end = Date.parse(`${deadline}T00:00:00`);
  const start = Date.parse(`${todayISOValue}T00:00:00`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) {
    return '';
  }
  const daysLeft = Math.ceil((end - start) / (24 * 60 * 60 * 1000));
  if (daysLeft <= 0 || current >= total) {
    return '';
  }
  return `${Math.ceil((total - current) / daysLeft)}`;
}

/** Parse `valueMap: ⭐=1,ok=2,great=3` into a lookup map. */
/**
 * Build a minimal valid PDF (one Helvetica stream per page, ASCII
 * text) from plain lines — a printable export without a dependency.
 * Non-ASCII is replaced with '?'.
 */
export function buildPdf(lines: readonly string[]): string {
  const escapePdfText = (s: string): string =>
    s
      .replace(/[^\x20-\x7E]/g, '?')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  const perPage = 45;
  const pageChunks: string[][] = [];
  for (let i = 0; i < lines.length; i += perPage) {
    pageChunks.push(lines.slice(i, i + perPage));
  }
  if (pageChunks.length === 0) {
    pageChunks.push([]);
  }
  const objects: string[] = [];
  const addObject = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const fontId = addObject(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  );
  const contentIds: number[] = [];
  for (const chunk of pageChunks) {
    const streamLines = ['BT', '/F1 11 Tf', '50 800 Td', '0 -14 Td'];
    for (const line of chunk) {
      streamLines.push(`(${escapePdfText(line)}) Tj`, '0 -14 Td');
    }
    streamLines.push('ET');
    const stream = streamLines.join('\n');
    contentIds.push(
      addObject(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    );
  }
  const pagesId = addObject('');
  const catalogId = addObject('');
  const pageIds = pageChunks.map((_, i) =>
    addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 842] /Contents ${contentIds[i]} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`
    )
  );
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return pdf;
}

export function parseValueMap(raw: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const part of raw.split(',')) {
    const eq = part.lastIndexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = part.slice(0, eq).trim();
    const value = Number.parseFloat(part.slice(eq + 1).trim());
    if (key !== '' && Number.isFinite(value)) {
      map.set(key, value);
    }
  }
  return map;
}

/** Parsed one-sentence log: "Water +250", "Water = 500", "Water done". */
export interface SentenceLog {
  name: string;
  kind: 'add' | 'set' | 'done';
  amount: number;
}

export function parseSentenceLog(text: string): SentenceLog | null {
  const trimmed = text.trim();
  const add = /^(.+?)\s*\+\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (add?.[1] !== undefined && add[2] !== undefined) {
    return {
      name: add[1].trim(),
      kind: 'add',
      amount: Number.parseFloat(add[2]),
    };
  }
  const set = /^(.+?)\s*=\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (set?.[1] !== undefined && set[2] !== undefined) {
    return {
      name: set[1].trim(),
      kind: 'set',
      amount: Number.parseFloat(set[2]),
    };
  }
  const done = /^(.+?)\s+done$/i.exec(trimmed);
  if (done?.[1] !== undefined) {
    return { name: done[1].trim(), kind: 'done', amount: 0 };
  }
  return null;
}

/**
 * Status label for a completion percent from threshold rules
 * ("100:Finished,50:Reading,0:To read"): the highest threshold
 * <= percent wins; '' when no rule matches.
 */
/**
 * True when a statusRules string holds at least one reachable entry:
 * a 0–100 threshold with a non-blank label (dialectic R9: a `150:Done`
 * entry is syntactically valid yet can never match a percent, and
 * composing it with the below-lowest '' write wiped the property on
 * every change with no warning — a bare `100:   ` was likewise valid).
 */
export function hasValidStatusRule(rulesRaw: string): boolean {
  return rulesRaw.split(',').some((part) => {
    const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(.*?)\s*$/.exec(part);
    if (match?.[1] === undefined || match[2] === undefined) {
      return false;
    }
    const threshold = Number.parseFloat(match[1]);
    return threshold <= 100 && match[2].trim() !== '';
  });
}

export function statusForPercent(percent: number, rulesRaw: string): string {
  let bestThreshold = -1;
  let bestLabel = '';
  for (const part of rulesRaw.split(',')) {
    const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(.+?)\s*$/.exec(part);
    if (match?.[1] === undefined || match[2] === undefined) {
      continue;
    }
    // Per-entry parity with hasValidStatusRule (R10): a trim-empty
    // label is invalid and must never win selection — in a mixed set
    // it shadowed the valid label and wrote whitespace over the
    // status property, the sole-entry wipe class in mixed form.
    if (match[2].trim() === '') {
      continue;
    }
    const threshold = Number.parseFloat(match[1]);
    if (percent >= threshold && threshold > bestThreshold) {
      bestThreshold = threshold;
      bestLabel = match[2];
    }
  }
  return bestLabel;
}

/** One candidate note for a rollup sum: its tags and frontmatter values. */
export interface RollupCandidate {
  tags: readonly string[];
  values: Readonly<Record<string, unknown>>;
}

/**
 * Sum one numeric frontmatter property across candidate notes carrying
 * a tag (rollup semantics). Pure: the vault walk lives in the host
 * (main.ts), this owns matching only. Tags compare case-insensitively
 * with or without a leading '#'; numeric strings parse like the
 * property branch ("10" counts, unlike the R7 first cut). Accepted
 * residual (R8 judge): nested descendant tags (#books/fiction for
 * #books) and space-joined scalar tag values do not match — exact-tag
 * semantics until a spec says otherwise.
 */
export function sumPropertyAcrossTag(
  candidates: readonly RollupCandidate[],
  tag: string,
  property: string
): number {
  const wanted = tag.replace(/^#/, '').trim().toLowerCase();
  if (wanted === '' || property === '') {
    return 0;
  }
  let sum = 0;
  for (const candidate of candidates) {
    const tagged = candidate.tags.some(
      (t) => t.replace(/^#/, '').trim().toLowerCase() === wanted
    );
    if (!tagged) {
      continue;
    }
    const value = candidate.values[property];
    const numeric =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number.parseFloat(value)
          : Number.NaN;
    if (Number.isFinite(numeric)) {
      sum += numeric;
    }
  }
  return sum;
}

/**
 * Read one row of a markdown table by first-cell label: returns the
 * numeric done/total cells from the `done`/`total` header columns
 * (undefined totals when the row or columns are absent).
 */
export function parseTableProgress(
  content: string,
  rowKey: string,
  doneHeader = 'done',
  totalHeader = 'total'
): { done: number; total: number } | undefined {
  const wanted = rowKey.trim().toLowerCase();
  if (wanted === '') {
    return undefined;
  }
  const rowCells = (line: string): string[] =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());
  let doneIdx = -1;
  let totalIdx = -1;
  for (const line of content.split('\n')) {
    if (!line.trim().startsWith('|')) {
      doneIdx = -1;
      totalIdx = -1;
      continue;
    }
    const cells = rowCells(line);
    if (doneIdx === -1 && totalIdx === -1) {
      // Header candidate: locate done/total columns by name.
      const lowered = cells.map((c) => c.toLowerCase());
      doneIdx = lowered.indexOf(doneHeader.toLowerCase());
      totalIdx = lowered.indexOf(totalHeader.toLowerCase());
      continue;
    }
    if (doneIdx < 0 || totalIdx < 0) {
      continue;
    }
    if ((cells[0] ?? '').toLowerCase() === wanted) {
      const done = Number.parseFloat(cells[doneIdx] ?? '');
      const total = Number.parseFloat(cells[totalIdx] ?? '');
      return {
        done: Number.isFinite(done) ? done : 0,
        total: Number.isFinite(total) ? total : 0,
      };
    }
  }
  return undefined;
}
