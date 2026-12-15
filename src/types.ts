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

/** Where a bar's value comes from (SOTA blueprint: four value semantics). */
export type BarSourceMode = 'manual' | 'time' | 'tasks' | 'property';

export const BAR_SOURCE_MODES: readonly BarSourceMode[] = [
  'manual',
  'time',
  'tasks',
  'property',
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
  };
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

  return {
    progressTerm: stringOr('progressTerm', defaults.progressTerm),
    totalTerm: stringOr('totalTerm', defaults.totalTerm),
    barColor: stringOr('barColor', defaults.barColor),
    backgroundColor: stringOr('backgroundColor', defaults.backgroundColor),
    transitionDuration: stringOr(
      'transitionDuration',
      defaults.transitionDuration
    ),
    legendFontSize: stringOr('legendFontSize', defaults.legendFontSize),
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
  };
}
