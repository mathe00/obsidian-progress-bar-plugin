/**
 * Shared domain types for the Interactive Progress Bar plugin.
 * Everything here is plain data - no Obsidian or DOM imports - so it can be
 * unit tested in isolation.
 */

/** Animation modes supported by a progress bar. */
export type AnimationMode = 'instant' | 'smooth' | 'wave';

/** All values are valid members of {@link AnimationMode}. */
export const ANIMATION_MODES: readonly AnimationMode[] = [
  'instant',
  'smooth',
  'wave',
];

/** Type guard narrowing an arbitrary string to an {@link AnimationMode}. */
export function isAnimationMode(value: string): value is AnimationMode {
  return (ANIMATION_MODES as readonly string[]).includes(value);
}

/** Where a bar's value comes from (derived semantics beyond manual). */
export type BarSourceMode =
  'manual' | 'time' | 'tasks' | 'property' | 'rollup' | 'table';

export const BAR_SOURCE_MODES: readonly BarSourceMode[] = [
  'manual',
  'time',
  'tasks',
  'property',
  'rollup',
  'table',
];

export function isBarSourceMode(value: string): value is BarSourceMode {
  return (BAR_SOURCE_MODES as readonly string[]).includes(value);
}

/** Elapsed-time window for `source: time` bars. */
export type TimeRange = 'day' | 'week' | 'month' | 'year' | 'custom';

export const TIME_RANGES: readonly TimeRange[] = [
  'day',
  'week',
  'month',
  'year',
  'custom',
];

export function isTimeRange(value: string): value is TimeRange {
  return (TIME_RANGES as readonly string[]).includes(value);
}

/** Longitudinal rendering for a bar's recorded history. */
export type HistoryView = 'none' | 'heatmap' | 'chart';

export const HISTORY_VIEWS: readonly HistoryView[] = [
  'none',
  'heatmap',
  'chart',
];

export function isHistoryView(value: string): value is HistoryView {
  return (HISTORY_VIEWS as readonly string[]).includes(value);
}

/** Persistence cadence: daily value reset, or one value per week (Monday key). */
export type BarCadence = 'daily' | 'weekly';

export const BAR_CADENCES: readonly BarCadence[] = ['daily', 'weekly'];

export function isBarCadence(value: string): value is BarCadence {
  return (BAR_CADENCES as readonly string[]).includes(value);
}

/** Global plugin settings, persisted by Obsidian in `data.json`. */
export interface PluginSettings {
  /** Placeholder replaced by the current progress inside legends. */
  progressTerm: string;
  /** Placeholder replaced by the total inside legends. */
  totalTerm: string;
  /** Default bar color when the code block does not define one. */
  barColor: string;
  /** Default track color when the code block does not define one. */
  backgroundColor: string;
  /** Default animation mode when the code block does not define one. */
  animation: AnimationMode;
  /** Default CSS transition duration (e.g. `"0.5s"`). */
  transitionDuration: string;
  /** Default legend font size (e.g. `"0.8em"`). */
  legendFontSize: string;
  /** Default value representing 100% of the bar. */
  total: number;
  /** Whether right-clicking a bar resets its progress to zero. */
  enableResetOnRightClick: boolean;
  /** Default longitudinal view for bars (`historyView` option). */
  historyView: HistoryView;
  /** Default grace days tolerated inside a streak (0 = strict). */
  graceDays: number;
  /**
   * Global vacation windows (raw "YYYY-MM-DD:YYYY-MM-DD,..." ranges):
   * those days are streak-neutral for every bar (Agenda Tasks pattern).
   */
  vacationRanges: string;
  /** Folder whose notes get an auto-attached lens bar ('' = off). */
  lensFolder: string;
  /** Frontmatter properties the lens bar reads. */
  lensDoneProperty: string;
  lensTotalProperty: string;
}

/** Factory returning fresh defaults so callers never share mutable state. */
export function createDefaultSettings(): PluginSettings {
  return {
    progressTerm: 'current_progress',
    totalTerm: 'total',
    barColor: '#4caf50',
    backgroundColor: '#e0e0e0',
    animation: 'smooth',
    transitionDuration: '0.5s',
    legendFontSize: '0.8em',
    total: 100,
    enableResetOnRightClick: true,
    historyView: 'none',
    graceDays: 0,
    vacationRanges: '',
    lensFolder: '',
    lensDoneProperty: 'done',
    lensTotalProperty: 'total',
  };
}

/**
 * Known CSS named colors (plus CSS-wide keywords) for pure validation.
 * Lives in types.ts so both settings normalization (load path) and
 * per-bar resolution (utils) share one definition.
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

/**
 * Pure CSS-color sanity check: hex, rgb()/rgba()/hsl()/hsla()
 * functional notation, or a known named color. Deterministic in
 * every DOM implementation (unlike CSS.supports on bare idents).
 */
export function isValidCssColor(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === '') return false;
  if (NAMED_CSS_COLORS.has(v)) return true;
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)) return true;
  return /^(?:rgb|rgba|hsl|hsla)\((?:[^()]|\([^()]*\))*\)$/.test(v);
}

/** {@linkcode parseBarSource} output with every field resolved against defaults. */
export interface ResolvedBarOptions {
  initialProgress: number;
  total: number;
  color: string;
  backgroundColor: string;
  increment: number;
  width: string;
  height: string;
  legend: string;
  animation: AnimationMode;
  transitionDuration: string;
  legendFontSize: string;
  name: string;
  /** Value semantics for this bar (see {@link BarSourceMode}). */
  sourceMode: BarSourceMode;
  /** Window for `source: time` bars; ignored otherwise. */
  timeRange: TimeRange;
  /** Custom window bounds for `timeRange: custom` (`YYYY-MM-DD`, may be ''). */
  customStart: string;
  customEnd: string;
  /** Frontmatter key read by `source: property` bars. */
  propertyName: string;
  /** Optional substring filter for `source: tasks` lines (case-insensitive). */
  taskFilter: string;
  /** Pace window (`YYYY-MM-DD`); empty disables the pace marker/terms. */
  startDate: string;
  deadline: string;
  /** Grace days tolerated inside this bar's streak. */
  graceDays: number;
  /** Longitudinal rendering for this bar. */
  historyView: HistoryView;
  /** Dark-theme overrides; empty means reuse the light color. */
  colorDark: string;
  backgroundColorDark: string;
  /** Persistence cadence (`cadence: weekly` keys history by Monday). */
  cadence: BarCadence;
  /** Inverted goal (at-most): fill/percent count down from total. */
  invert: boolean;
  /** Other note to derive from (tasks/property) or write back to. */
  targetNote: string;
  /** Frontmatter key updated on manual changes (write-back). */
  writeProgressTo: string;
  /** Frontmatter key for threshold status write-back (statusTo). */
  statusTo: string;
  /** Status thresholds "100:Finished,50:Reading,0:To read". */
  statusRulesRaw: string;
  /** Tag summed by `source: rollup` (with or without '#'). */
  tagFilter: string;
  /** Row label for `source: table` markdown-table lookup. */
  tableRowKey: string;
  /** Checkbox characters counting as done for `source: tasks`. */
  doneChars: string;
  /** Raw `valueMap: ⭐=1,ok=2` mapping for property values. */
  valueMapRaw: string;
  /** Minimum-set member: {perfect} counts only minimum bars when any exist. */
  minimum: boolean;
  /** Stable identity decoupled from the display name (survives renames). */
  id: string;
  /** Life range: days outside [lifeFrom, lifeTo] neither render nor count. */
  lifeFrom: string;
  lifeTo: string;
  /** Handover periods "YYYY-MM-DD:Label,..." for boundary markers + {period}. */
  periodsRaw: string;
  /**
   * Human-readable problems found in the code block (unknown options,
   * invalid numeric values…), rendered inline under the bar instead of
   * failing silently. Empty for a well-formed block.
   */
  warnings: readonly string[];
}

/** One persisted snapshot: today's value plus the recorded day history. */
export interface MemoryEntry {
  /** ISO date (`YYYY-MM-DD`) the entry was last updated. */
  date: string;
  /** Progress value at last update. */
  progress: number;
  /**
   * Longitudinal record: local date -> progress that day. Capped at
   * 366 days by the store. Optional for backward compatibility with
   * memory files written before history existed.
   */
  history?: Record<string, number>;
  /** Per-bar grace snapshot at last write (export uses it for streaks). */
  graceDays?: number;
  /** Per-bar total snapshot at last write (status-bar/export views). */
  total?: number;
  /** Per-bar cadence snapshot (weekly keys are Monday dates). */
  cadence?: BarCadence;
  /** Per-bar invert snapshot (sentence/MCP writers need it to sign). */
  invert?: boolean;
  /** Per-bar source snapshot (external writers refuse derived bars). */
  sourceMode?: BarSourceMode;
  /** Bar name snapshot (exact sentence/MCP name resolution). */
  name?: string;
  /** initialProgress snapshot (writers' current-value fallback). */
  initial?: number;
  /** Minimum-set snapshot (export perfect-day parity with legend). */
  minimum?: boolean;
  /** Stable bar id snapshot (rename-proof resolution). */
  id?: string;
  /** Life-range snapshots (export streak exclusion). */
  lifeFrom?: string;
  lifeTo?: string;
  /**
   * Prospective definition snapshots per recorded date: evaluations
   * (streak invert/total) use the definition in force that day.
   */
  definitions?: Record<
    string,
    { total?: number; cadence?: BarCadence; invert?: boolean }
  >;
}

/** Shape of `progressBarMemory.json`: keyed by `<notePath>-<barName>`. */
export type MemoryData = Record<string, MemoryEntry>;

/**
 * Rebuild validated settings from arbitrary persisted data (`data.json`).
 * Unknown or malformed fields silently fall back to defaults, so a corrupted
 * file can never crash the plugin at startup.
 *
 * @param saved whatever `plugin.loadData()` returned
 */
export function normalizePluginSettings(saved: unknown): PluginSettings {
  const defaults = createDefaultSettings();
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) {
    return defaults;
  }

  const fields = new Map(Object.entries(saved as Record<string, unknown>));

  /** Keep strings only when non-blank; anything else falls back. */
  const stringOr = (key: string, fallback: string): string => {
    const value = fields.get(key);
    return typeof value === 'string' && value.trim() !== '' ? value : fallback;
  };

  const animationCandidate = fields.get('animation');
  const totalCandidate = fields.get('total');
  const resetCandidate = fields.get('enableResetOnRightClick');
  const historyViewCandidate = fields.get('historyView');
  const graceCandidate = fields.get('graceDays');

  // Load-path validation mirrors the settings-tab validators (M4):
  // a hand-edited or legacy data.json must not smuggle invalid CSS
  // values past normalization into every bar's defaults.
  const colorOr = (key: string, fallback: string): string => {
    const v = stringOr(key, fallback);
    return isValidCssColor(v) ? v : fallback;
  };
  const durationOr = (key: string, fallback: string): string => {
    const v = stringOr(key, fallback);
    return /^\d+(?:\.\d+)?(?:ms|s)$/.test(v.trim()) ? v : fallback;
  };
  const fontSizeOr = (key: string, fallback: string): string => {
    const v = stringOr(key, fallback);
    return /^\d+(?:\.\d+)?(?:px|em|rem|pt|%)$/.test(v.trim()) ? v : fallback;
  };
  const termOr = (key: string, fallback: string): string => {
    const v = stringOr(key, fallback);
    return v.trim() !== '' && !/[\s{}]/.test(v) ? v : fallback;
  };
  // Vacation windows: keep only well-formed, non-reversed ranges.
  const vacationClean = stringOr('vacationRanges', defaults.vacationRanges)
    .split(',')
    .map((part) =>
      /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(part)
    )
    .filter(
      (m): m is RegExpExecArray => m !== null && (m[1] ?? '') <= (m[2] ?? '')
    )
    .map((m) => `${m[1]}:${m[2]}`)
    .join(',');

  return {
    progressTerm: termOr('progressTerm', defaults.progressTerm),
    totalTerm: termOr('totalTerm', defaults.totalTerm),
    barColor: colorOr('barColor', defaults.barColor),
    backgroundColor: colorOr('backgroundColor', defaults.backgroundColor),
    transitionDuration: durationOr(
      'transitionDuration',
      defaults.transitionDuration
    ),
    legendFontSize: fontSizeOr('legendFontSize', defaults.legendFontSize),
    animation:
      typeof animationCandidate === 'string' &&
      isAnimationMode(animationCandidate)
        ? animationCandidate
        : defaults.animation,
    total:
      typeof totalCandidate === 'number' &&
      Number.isFinite(totalCandidate) &&
      totalCandidate > 0
        ? totalCandidate
        : defaults.total,
    enableResetOnRightClick:
      typeof resetCandidate === 'boolean'
        ? resetCandidate
        : defaults.enableResetOnRightClick,
    historyView:
      typeof historyViewCandidate === 'string' &&
      isHistoryView(historyViewCandidate)
        ? historyViewCandidate
        : defaults.historyView,
    graceDays:
      typeof graceCandidate === 'number' &&
      Number.isFinite(graceCandidate) &&
      graceCandidate >= 0
        ? Math.floor(graceCandidate)
        : defaults.graceDays,
    vacationRanges: vacationClean,
    lensFolder: stringOr('lensFolder', defaults.lensFolder),
    lensDoneProperty: termOr('lensDoneProperty', defaults.lensDoneProperty),
    lensTotalProperty: termOr('lensTotalProperty', defaults.lensTotalProperty),
  };
}
