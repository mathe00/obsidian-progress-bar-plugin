/**
 * Interactive progress bar rendered inside markdown code blocks.
 *
 * Lifecycle follows the canonical Obsidian pattern: the code-block processor
 * calls `ctx.addChild(new ProgressBar(...))`, and this child component renders
 * during its own `onload()`. Unloading the plugin (or removing the note view)
 * automatically detaches registered DOM events - no manual cleanup needed.
 *
 * Fixes compared to the legacy single-file implementation:
 * - `wave.svg` is now really embedded (the old code referenced an undefined
 *   `waveSVG` variable and crashed with a ReferenceError),
 * - clicks are attached through `registerDomEvent`,
 * - persistence goes through the vault adapter instead of raw `fs`.
 */

// Runtime value imports (not type-only): the class below extends
// MarkdownRenderChild and shows undo Notices; Obsidian provides both
// implementations through the external bundle.
import { MarkdownRenderChild, Modal, Notice } from 'obsidian';
import { type ProgressMemoryStore } from './memory';
import { type PluginSettings, type ResolvedBarOptions } from './types';
import {
  applyLegendTemplate,
  clampToTotal,
  countTasks,
  dailyNeeded,
  nextProgressAfterClick,
  isOutsideLife,
  paceFraction,
  paceLabel,
  parseLifePeriods,
  parseVacationRanges,
  periodLabelOn,
  parseTableProgress,
  parseValueMap,
  percentOf,
  projectedEtaDate,
  recordHistoryValue,
  resolveBarOptions,
  hasValidStatusRule,
  statusForPercent,
  streakWithGrace,
  timeFraction,
  todayISO,
  trendDelta,
  weekKeyOf,
} from './utils';

// Embedded at bundle time by esbuild's `dataurl` loader (see esbuild.config.mjs).
import waveImageUrl from '../wave.svg';

/**
 * Everything {@link ProgressBar} needs from the plugin.
 * `ProgressBarsPlugin` satisfies this structurally, which keeps the component
 * unit-testable with a plain object instead of an Obsidian mock.
 */
export interface ProgressBarHost {
  readonly settings: PluginSettings;
  readonly memory: ProgressMemoryStore;
  /** App handle for modals (real plugin provides it; tests may omit). */
  app?: ConstructorParameters<typeof Modal>[0];
  /** Raw note content for `source: tasks` bars (vault adapter read). */
  readNoteContent?(notePath: string): Promise<string>;
  /** Frontmatter value for `source: property` bars. */
  getPropertyValue?(notePath: string, key: string): Promise<unknown>;
  /** Write a frontmatter value (`writeTo` / status write-back). */
  writePropertyValue?(
    notePath: string,
    key: string,
    value: number | string
  ): Promise<void>;
  /** Sum a numeric property across notes carrying a tag (rollup). */
  sumPropertyAcrossTag?(tag: string, property: string): Promise<number>;
  /** Notified after each successful persist (status-bar refresh). */
  onProgressRecorded?(): void;
}

/**
 * Gear adjust modal: steppers, exact value, any-date backfill,
 * paused-day marking, and reset — the single discoverable path for
 * precise control (dialectic O4: history cells are display-only now,
 * so this modal is the AA-sized route to every adjustment).
 * Modal does not extend Component (no registerDomEvent in the API),
 * so modal-internal listeners use addEventListener directly.
 */
class AdjustModal extends Modal {
  constructor(
    app: ConstructorParameters<typeof Modal>[0],
    private readonly barName: string,
    private readonly initialDate: string,
    private readonly initialValue: number,
    private readonly increment: number,
    private readonly resetEnabled: boolean,
    private readonly onSave: (
      date: string,
      value: number,
      paused: boolean
    ) => void,
    private readonly onReset: () => void
  ) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: `Adjust ${this.barName}` });
    const dateInput = contentEl.createEl('input', {
      type: 'date',
      value: this.initialDate,
    });
    dateInput.setAttribute('aria-label', 'Date');
    const valueInput = contentEl.createEl('input', {
      type: 'number',
      value: String(this.initialValue),
    });
    valueInput.setAttribute('aria-label', 'Progress value for this day');
    const stepButton = (label: string, delta: number): HTMLElement => {
      const btn = contentEl.createEl('button', { text: label });
      btn.setAttribute('aria-label', label);
      btn.addEventListener('click', () => {
        const current = Number.parseInt(valueInput.value, 10) || 0;
        valueInput.value = String(Math.max(0, current + delta));
      });
      return btn;
    };
    stepButton(`-${this.increment}`, -this.increment);
    stepButton(`+${this.increment}`, this.increment);
    const pauseLabel = contentEl.createEl('label', {
      text: ' Paused day (streak-safe)',
    });
    const pauseInput = contentEl.createEl('input', { type: 'checkbox' });
    pauseInput.setAttribute('aria-label', 'Paused day');
    pauseLabel.prepend(pauseInput);
    const errorEl = contentEl.createEl('p', {});
    errorEl.setAttribute('role', 'alert');
    const saveButton = contentEl.createEl('button', {
      text: 'Save',
      cls: 'mod-cta',
    });
    saveButton.addEventListener('click', () => {
      const date = dateInput.value;
      const value = Number.parseInt(valueInput.value, 10);
      const paused = pauseInput.checked;
      const fail = (message: string): void => {
        // Stay open with visible feedback (dialectic O2): silent close
        // on invalid input taught users their value was saved.
        errorEl.textContent = message;
        valueInput.setAttribute('aria-invalid', 'true');
      };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        fail('Choose a valid date.');
        return;
      }
      if (date > todayISO()) {
        fail('Date cannot be in the future.');
        return;
      }
      if (!paused && (!Number.isFinite(value) || value < 0)) {
        fail('Enter a progress value of 0 or more, or mark the day paused.');
        return;
      }
      valueInput.removeAttribute('aria-invalid');
      this.onSave(date, value, paused);
      this.close();
    });
    const resetButton = contentEl.createEl('button', { text: 'Reset bar' });
    if (!this.resetEnabled) {
      resetButton.disabled = true;
      resetButton.title = 'Reset is disabled in Settings';
    }
    resetButton.addEventListener('click', () => {
      this.onReset();
      this.close();
    });
  }
}

/** Fallback duration (ms) for the wave flourish when parsing fails. */
const DEFAULT_WAVE_ANIMATION_MS = 500;

/** One interactive, persisted, clickable progress bar. */
export class ProgressBar extends MarkdownRenderChild {
  // Parameter properties keep the eslint `parameter-properties` rule happy.
  private readonly options: ResolvedBarOptions;

  /** Current progress value, always clamped to `[0, total]`. */
  private progress = 0;

  private fillEl: HTMLElement | null = null;
  private trackEl: HTMLElement | null = null;
  private legendEl: HTMLElement | null = null;
  private historyEl: HTMLElement | null = null;
  private warningEl: HTMLElement | null = null;
  private gearEl: HTMLElement | null = null;
  /** Drag-scrub state: pointer x at press, whether the drag passed threshold. */
  private dragStartX: number | null = null;
  private dragging = false;

  /**
   * Live registry for {perfect}: notePath -> instanceId -> entry.
   * Instance-keyed (duplicate bar names in one note cannot collide
   * or delete a live sibling). Updated on load/every change, entries
   * removed on unload; peers refresh their {perfect} legend so
   * completing the last bar updates siblings immediately (G7).
   */
  private static nextInstanceId = 0;
  /** Live instances, for source-change refresh (metadataCache events). */
  private static readonly instances = new Set<ProgressBar>();

  /** Re-derive every derived bar reading from `sourcePath`. */
  static refreshDerivedFor(sourcePath: string): void {
    for (const bar of ProgressBar.instances) {
      // Rollup bars sum across the whole vault: their "source" is any
      // tagged note, so every metadata change must recompute them,
      // not only changes to the rollup bar's own note (R8 D1).
      if (
        bar.sourceNotePath === sourcePath ||
        bar.options.sourceMode === 'rollup'
      ) {
        void bar.refreshDerived();
      }
    }
  }

  /** Reload all derived bars (rename: paths changed under them). */
  static refreshAllDerived(): void {
    for (const bar of ProgressBar.instances) {
      void bar.refreshDerived();
    }
  }

  /** Repaint theme-dependent colors on every live bar (css-change). */
  static refreshAllColors(): void {
    for (const bar of ProgressBar.instances) {
      bar.refreshColors();
    }
  }
  private static readonly registry = new Map<
    string,
    Map<number, { pct: number; minimum: boolean; component: ProgressBar }>
  >();
  private readonly instanceId = ++ProgressBar.nextInstanceId;
  /** Total actually used for percentages (tasks mode: live count). */
  private effectiveTotal: number;
  /** Recorded day history (today merged in-memory on change). */
  private history: Record<string, number> = {};
  /** Snapshot fields as loaded from the memory entry (skip logic). */
  private loadedSnapshot: {
    total: number | undefined;
    cadence: string | undefined;
    invert: boolean | undefined;
    graceDays: number | undefined;
    lifeFrom: string | undefined;
    lifeTo: string | undefined;
    sourceMode: string | undefined;
    name: string | undefined;
    initial: number | undefined;
    minimum: boolean | undefined;
  } = {
    total: undefined,
    cadence: undefined,
    invert: undefined,
    graceDays: undefined,
    lifeFrom: undefined,
    lifeTo: undefined,
    sourceMode: undefined,
    name: undefined,
    initial: undefined,
    minimum: undefined,
  };

  /** Prospective per-day definition snapshots from the memory entry. */
  private definitions: Record<
    string,
    { total?: number; cadence?: 'daily' | 'weekly'; invert?: boolean }
  > = {};
  /** Runtime warnings (derived-source failures) shown like parse warnings. */
  private runtimeWarnings: string[] = [];
  /** Pending long-press (touch reset) timer; null when not pressing. */
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  /** Debounced drag persist timer + the value it will write. */
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPersistValue: number | null = null;
  /** Set when a long-press fired, so the trailing pointerup click is eaten. */
  private suppressNextClick = false;

  constructor(
    private readonly host: ProgressBarHost,
    source: string,
    private readonly notePath: string,
    containerEl: HTMLElement,
    /** Pre-resolved options (plural group processor sorts/reuses them). */
    resolvedOptions?: ResolvedBarOptions
  ) {
    super(containerEl);
    this.options = resolvedOptions ?? resolveBarOptions(source, host.settings);
    this.effectiveTotal = this.options.total;
  }

  /**
   * Async initialization promise captured by {@linkcode onload}.
   * Exposed through {@linkcode whenReady} so callers/tests can await it
   * despite the void-returning base class signature.
   */
  private ready: Promise<void> | null = null;
  /** Set on unload: an in-flight initialize must not render/register after it. */
  private cancelled = false;
  /**
   * Monotonic derived-load sequence: overlapping refreshes capture
   * their sequence at load start; only the newest load may snapshot
   * or paint, so a late stale read can never overwrite fresher
   * history (dialectic R8 D2, IO-backed tasks/table modes).
   */
  private derivedLoadSeq = 0;

  // The base signature returns void; keep it sync and drive the async part
  // separately to satisfy no-misused-promises while never leaking unhandled
  // rejections.
  override onload(): void {
    this.ready = this.initialize().catch((error: unknown) => {
      console.error(
        '[progress-bar-plugin] Failed to render progress bar:',
        error
      );
    });
  }

  /** Resolves once the bar is rendered and interactive. */
  whenReady(): Promise<void> {
    return this.ready ?? Promise.resolve();
  }

  private async initialize(): Promise<void> {
    // Clamp on load: a saved value can exceed a since-edited smaller total.
    // Derived bars clamp to effectiveTotal (tasks/table live totals set
    // during loadDerivedProgress): re-clamping to the declared total made
    // the first render disagree with every later refresh (dialectic R7 A2).
    this.progress = clampToTotal(
      await this.loadInitialProgress(),
      this.effectiveTotal
    );
    if (this.cancelled) {
      return; // unloaded while loading: never render or register (R6 D2)
    }
    this.updateRegistry();
    ProgressBar.instances.add(this);
    this.render();
    this.registerEvents();
    if (this.options.sourceMode === 'time') {
      // Time bars go stale across day/week boundaries without a
      // refresh trigger: recompute derived value once a minute.
      this.registerInterval(
        this.win().setInterval(() => {
          void this.refreshDerived();
        }, 60000)
      );
    }
  }

  /**
   * Stable persistence key: one bar is scoped to one note. When the
   * block carries a stable `id:`, the key follows the id so renames
   * of the display name never orphan history (wave-6 Cardistry
   * pattern); legacy name-keyed entries remain readable as fallback.
   */
  private get memoryKey(): string {
    return this.options.id !== ''
      ? `${this.notePath}-id:${this.options.id}`
      : `${this.notePath}-${this.options.name}`;
  }

  private get legacyMemoryKey(): string {
    return `${this.notePath}-${this.options.name}`;
  }

  /** History key for "now": today, or the week's Monday when weekly. */
  private get persistDate(): string {
    return this.options.cadence === 'weekly'
      ? weekKeyOf(todayISO())
      : todayISO();
  }

  /** Note that derived sources read from (cross-note override). */
  private get sourceNotePath(): string {
    return this.options.targetNote !== ''
      ? this.options.targetNote
      : this.notePath;
  }

  /** Completion percent as displayed (inverted goals count up to 100). */
  private displayPercent(): number {
    const raw = percentOf(this.progress, this.effectiveTotal);
    return this.options.invert ? 100 - raw : raw;
  }

  private updateRegistry(): void {
    // Funnel guard (R8 T5): no path — gear-modal save, refresh, clicks —
    // may resurrect a dead bar into the perfect-day registry after unload.
    if (this.cancelled) {
      return;
    }
    let byId = ProgressBar.registry.get(this.notePath);
    if (byId === undefined) {
      byId = new Map();
      ProgressBar.registry.set(this.notePath, byId);
    }
    byId.set(this.instanceId, {
      pct: this.displayPercent(),
      minimum: this.options.minimum,
      component: this,
    });
    // Refresh siblings' {perfect} legends now, not on their next change.
    for (const peer of byId.values()) {
      if (peer.component !== this) {
        peer.component.updateLegend();
      }
    }
  }

  override onunload(): void {
    this.cancelled = true;
    const peers = ProgressBar.registry.get(this.notePath);
    peers?.delete(this.instanceId);
    if (peers !== undefined && peers.size === 0) {
      ProgressBar.registry.delete(this.notePath);
    }
    // Siblings' {perfect} may flip when this bar leaves — refresh them.
    peers?.forEach((peer) => {
      peer.component.updateLegend();
    });
    ProgressBar.instances.delete(this);
    if (this.pressTimer !== null) {
      clearTimeout(this.pressTimer);
      this.pressTimer = null;
    }
    this.dragging = false;
    this.dragStartX = null;
    // Flush a debounced drag persist so the last scrubbed value lands.
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
      if (this.pendingPersistValue !== null) {
        void this.writePersisted(this.pendingPersistValue);
        this.pendingPersistValue = null;
      }
    }
  }

  /** Recompute a derived bar after its source note changed. */
  async refreshDerived(): Promise<void> {
    if (!this.isDerived || this.cancelled) {
      return;
    }
    this.runtimeWarnings = [];
    const seqAtStart = this.derivedLoadSeq;
    const value = await this.loadDerivedProgress();
    if (this.cancelled || this.derivedLoadSeq !== seqAtStart + 1) {
      // Unloaded while the refresh was in flight: never re-register a
      // dead bar in the perfect-day registry (dialectic R7 A3 — the R6
      // guard covered initialize only). A newer load started meanwhile:
      // this stale completion must not paint over it (R8 D2).
      return;
    }
    this.progress = clampToTotal(value, this.effectiveTotal);
    this.updateRegistry();
    this.applyFill();
    this.renderWarnings();
    this.renderHistory();
  }

  /** Repaint track/fill/history colors after a theme change. */
  refreshColors(): void {
    const colors = this.effectiveColors();
    if (this.trackEl !== null) {
      this.trackEl.style.backgroundColor = colors.track;
    }
    if (this.fillEl !== null) {
      this.fillEl.style.backgroundColor = colors.fill;
    }
    this.renderHistory();
  }

  /**
   * Resolve the starting value by source mode:
   * - manual: today's saved progress if any, else `initialProgress`
   *   (the legacy build ignored that option and always restarted at
   *   zero - fixed here);
   * - time/tasks/property: derived live (see {@link loadDerivedProgress}).
   * Also captures the recorded history for streaks/rendering.
   */
  private async loadInitialProgress(): Promise<number> {
    const data = await this.host.memory.load();
    const entry =
      data[this.memoryKey] ??
      (this.options.id !== '' ? data[this.legacyMemoryKey] : undefined);
    this.history = entry?.history ?? {};
    this.definitions = entry?.definitions ?? {};
    this.loadedSnapshot = {
      total: entry?.total,
      cadence: entry?.cadence,
      invert: entry?.invert,
      graceDays: entry?.graceDays,
      lifeFrom: entry?.lifeFrom,
      lifeTo: entry?.lifeTo,
      sourceMode: entry?.sourceMode,
      name: entry?.name,
      initial: entry?.initial,
      minimum: entry?.minimum,
    };
    if (this.options.sourceMode !== 'manual') {
      return this.loadDerivedProgress();
    }
    if (entry?.date === this.persistDate) {
      return entry.progress;
    }
    return this.options.initialProgress;
  }

  /** Live value for derived bars; today's snapshot joins the history. */
  private async loadDerivedProgress(): Promise<number> {
    const seq = ++this.derivedLoadSeq;
    const options = this.options;
    let derived = options.initialProgress;
    // Deferred paint state (R9 F1): a stale load must not mutate
    // effectiveTotal or runtimeWarnings after the fresh paint — both
    // are applied only past the sequence guard below.
    let pendingTotal: number | null = null;
    const pendingWarnings: string[] = [];
    switch (options.sourceMode) {
      case 'time': {
        const fraction = timeFraction(
          options.timeRange,
          new Date(),
          options.customStart,
          options.customEnd
        );
        derived = Math.round(fraction * options.total);
        break;
      }
      case 'tasks': {
        const content =
          (await this.host.readNoteContent?.(this.sourceNotePath)) ?? '';
        const counts = countTasks(
          content,
          options.taskFilter,
          options.doneChars
        );
        if (counts.total === 0) {
          pendingWarnings.push(
            `no tasks found${options.taskFilter !== '' ? ` matching "${options.taskFilter}"` : ''} in ${this.sourceNotePath}`
          );
        }
        pendingTotal = counts.total > 0 ? counts.total : options.total;
        derived = counts.done;
        break;
      }
      case 'property': {
        const raw =
          options.propertyName === ''
            ? undefined
            : await this.host.getPropertyValue?.(
                this.sourceNotePath,
                options.propertyName
              );
        const mapped =
          typeof raw === 'string'
            ? parseValueMap(options.valueMapRaw).get(raw.trim())
            : undefined;
        const numeric =
          mapped ??
          (typeof raw === 'number'
            ? raw
            : Number.parseFloat(String(raw ?? '')));
        if (Number.isFinite(numeric)) {
          derived = numeric;
        } else {
          pendingWarnings.push(
            `property "${options.propertyName}" is missing or not numeric`
          );
        }
        break;
      }
      case 'rollup': {
        if (options.tagFilter === '') {
          pendingWarnings.push('rollup needs a tagFilter');
        }
        derived =
          (await this.host.sumPropertyAcrossTag?.(
            options.tagFilter,
            options.propertyName
          )) ?? 0;
        break;
      }
      case 'table': {
        const content =
          (await this.host.readNoteContent?.(this.sourceNotePath)) ?? '';
        const parsed = parseTableProgress(content, options.tableRowKey);
        if (parsed === undefined) {
          pendingWarnings.push(
            `no table row "${options.tableRowKey}" in ${this.sourceNotePath}`
          );
        } else {
          pendingTotal = parsed.total > 0 ? parsed.total : options.total;
          derived = parsed.done;
        }
        break;
      }
      case 'manual':
        break;
    }
    const loadTotal = pendingTotal ?? this.effectiveTotal;
    const clamped = clampToTotal(derived, loadTotal);
    if (this.cancelled || seq !== this.derivedLoadSeq) {
      // Unloaded mid-load: a dead bar must not persist snapshots or
      // rotate history after unload (the other half of R7 A3). A newer
      // load superseded this one: its snapshot must not overwrite the
      // fresher read's history either (R8 D2), and its pending total/
      // warnings are discarded instead of mutating settled paint
      // state (R9 F1).
      return clamped;
    }
    this.effectiveTotal = loadTotal;
    for (const warning of pendingWarnings) {
      this.pushRuntimeWarning(warning);
    }
    // Snapshot today's derived value so streaks/history stay truthful
    // across renders — but skip the write entirely when unchanged:
    // metadata-refresh storms must not rotate backups per event.
    const snapshot = this.loadedSnapshot;
    const snapshotCurrent =
      snapshot.total === this.effectiveTotal &&
      snapshot.cadence === options.cadence &&
      snapshot.invert === options.invert &&
      snapshot.graceDays === options.graceDays &&
      (snapshot.lifeFrom ?? '') === options.lifeFrom &&
      (snapshot.lifeTo ?? '') === options.lifeTo &&
      snapshot.sourceMode === options.sourceMode &&
      snapshot.name === options.name &&
      snapshot.initial === options.initialProgress &&
      snapshot.minimum === options.minimum;
    if (this.history[this.persistDate] !== clamped || !snapshotCurrent) {
      this.loadedSnapshot = {
        total: this.effectiveTotal,
        cadence: options.cadence,
        invert: options.invert,
        graceDays: options.graceDays,
        lifeFrom: options.lifeFrom === '' ? undefined : options.lifeFrom,
        lifeTo: options.lifeTo === '' ? undefined : options.lifeTo,
        sourceMode: options.sourceMode,
        name: options.name,
        initial: options.initialProgress,
        minimum: options.minimum,
      };
      void this.host.memory
        .recordProgress(this.memoryKey, this.persistDate, clamped, {
          graceDays: options.graceDays,
          total: this.effectiveTotal,
          cadence: options.cadence,
          invert: options.invert,
          sourceMode: options.sourceMode,
          name: options.name,
          initial: options.initialProgress,
          minimum: options.minimum,
          id: options.id === '' ? undefined : options.id,
          lifeFrom: options.lifeFrom,
          lifeTo: options.lifeTo,
        })
        .catch(() => undefined);
    }
    this.history = recordHistoryValue(this.history, this.persistDate, clamped);
    return clamped;
  }

  /** Dark-theme color pair when the OS/browser prefers dark. */
  private effectiveColors(): { fill: string; track: string } {
    // Obsidian's own theme class wins when present; otherwise follow
    // the OS/browser preference (documented system-theme behaviour).
    const body = document.body;
    const dark =
      typeof window !== 'undefined' &&
      (body.classList.contains('theme-dark') ||
        (!body.classList.contains('theme-light') &&
          typeof this.win().matchMedia === 'function' &&
          this.win().matchMedia('(prefers-color-scheme: dark)').matches));
    return {
      fill:
        dark && this.options.colorDark !== ''
          ? this.options.colorDark
          : this.options.color,
      track:
        dark && this.options.backgroundColorDark !== ''
          ? this.options.backgroundColorDark
          : this.options.backgroundColor,
    };
  }

  private get isDerived(): boolean {
    return this.options.sourceMode !== 'manual';
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  private render(): void {
    const containerEl = this.containerEl;
    containerEl.style.display = 'flex';
    containerEl.style.flexDirection = 'column';
    containerEl.style.marginBottom = '1em';

    const colors = this.effectiveColors();
    const trackEl = this.doc().createElement('div');
    trackEl.style.display = 'flex';
    trackEl.style.alignItems = 'center';
    trackEl.style.backgroundColor = colors.track;
    trackEl.style.borderRadius = '5px';
    trackEl.style.overflow = 'hidden';
    trackEl.style.width = this.options.width;
    trackEl.style.height = this.options.height;
    trackEl.style.cursor = 'pointer';
    trackEl.style.position = 'relative';
    // Expose the bar as an operable slider (UX audit DESK-KEYBOARD):
    // focusable, with min/max/now kept in sync by applyFill(). Without
    // this, keyboard and screen-reader users could not operate the bar
    // at all — it was a plain div with a pointer cursor.
    trackEl.tabIndex = 0;
    trackEl.dataset['progressBar'] = '';
    trackEl.setAttribute('role', 'slider');
    if (this.isDerived) {
      trackEl.setAttribute('aria-readonly', 'true');
    }
    trackEl.setAttribute('aria-valuemin', '0');
    trackEl.setAttribute('aria-valuemax', `${this.effectiveTotal}`);
    // Accessible name starts generic; updateLegend() replaces it with
    // the RENDERED legend text (never the raw {placeholder} template).
    trackEl.setAttribute('aria-label', `Progress: ${this.options.name}`);
    trackEl.title = this.isDerived
      ? `Derived from ${this.options.sourceMode} (read-only)`
      : 'Click to increment · Right-click or long-press to reset · Arrow keys to adjust';
    this.trackEl = trackEl;

    this.fillEl = this.doc().createElement('div');
    this.fillEl.style.height = '100%';
    this.fillEl.style.backgroundColor = colors.fill;
    this.applyTransition(this.fillEl);
    trackEl.appendChild(this.fillEl);

    // Pace marker: where progress SHOULD be by today (deadline window).
    const expected = paceFraction(
      this.options.startDate,
      this.options.deadline,
      new Date()
    );
    if (expected !== null) {
      const marker = this.doc().createElement('div');
      marker.dataset['paceMarker'] = '';
      marker.title = 'Expected progress by today';
      marker.style.position = 'absolute';
      marker.style.top = '0';
      marker.style.bottom = '0';
      marker.style.left = `${expected * 100}%`;
      marker.style.width = '2px';
      marker.style.backgroundColor = 'var(--text-normal, #333)';
      trackEl.appendChild(marker);
    }

    // Gear adjust button (24px AA target): the discoverable path to
    // steppers, exact values, any-date backfill, and reset. History
    // cells are display-only since this exists (dialectic O4).
    const gearEl = this.doc().createElement('button');
    gearEl.type = 'button';
    gearEl.dataset['gearButton'] = '';
    gearEl.textContent = '⚙';
    gearEl.setAttribute('aria-label', `Adjust ${this.options.name}`);
    gearEl.title = 'Adjust value, backfill a day, or reset';
    gearEl.style.position = 'absolute';
    gearEl.style.right = '2px';
    gearEl.style.top = '50%';
    gearEl.style.transform = 'translateY(-50%)';
    gearEl.style.width = '24px';
    gearEl.style.height = '24px';
    gearEl.style.minWidth = '24px';
    gearEl.style.padding = '0';
    gearEl.style.border = 'none';
    gearEl.style.background = 'transparent';
    gearEl.style.cursor = 'pointer';
    gearEl.style.fontSize = '13px';
    gearEl.style.lineHeight = '1';
    trackEl.appendChild(gearEl);
    this.gearEl = gearEl;

    containerEl.appendChild(trackEl);

    if (this.options.legend !== '') {
      this.legendEl = this.doc().createElement('div');
      this.legendEl.style.fontSize = this.options.legendFontSize;
      this.legendEl.style.textAlign = 'center';
      // Announce value changes to assistive tech (PERF-PROGRESS-A11Y).
      this.legendEl.setAttribute('aria-live', 'polite');
      containerEl.appendChild(this.legendEl);
    }

    this.renderWarnings();

    this.renderHistory();
    this.applyFill();
  }

  /** De-duplicated runtime warning (refreshes must not grow the list). */
  private pushRuntimeWarning(message: string): void {
    if (!this.runtimeWarnings.includes(message)) {
      this.runtimeWarnings.push(message);
    }
  }

  /**
   * (Re)build the issue-card warnings from parse + runtime warnings,
   * inserted before the history view. Called at render and after
   * every derived refresh so fixed sources clear their warning.
   */
  private renderWarnings(): void {
    this.warningEl?.remove();
    this.warningEl = null;
    const allWarnings = [...this.options.warnings, ...this.runtimeWarnings];
    if (allWarnings.length === 0) {
      return;
    }
    const warningEl = this.doc().createElement('div');
    warningEl.className = 'progress-bar-warning';
    warningEl.style.fontSize = '0.85em';
    for (const warning of allWarnings) {
      const row = this.doc().createElement('div');
      row.textContent = `Progress bar: ${warning}`;
      warningEl.appendChild(row);
    }
    this.warningEl = warningEl;
    this.containerEl.insertBefore(warningEl, this.historyEl);
  }

  /** Local ISO date `days` before today (negative = future). */
  private dateDaysAgo(days: number): string {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return todayISO(d);
  }

  /**
   * Longitudinal view under the bar: 12-week heatmap or 14-day chart.
   * Cells are real buttons: clicking one backfills that day (modal).
   * Rebuilt on every render and refreshed after a backfill save.
   */
  private renderHistory(): void {
    const view = this.options.historyView;
    if (view === 'none') {
      return;
    }
    const containerEl = this.containerEl;
    // Refresh path: drop the previous history node first.
    this.historyEl?.remove();
    const wrap = this.doc().createElement('div');
    wrap.dataset['historyView'] = view;
    wrap.style.marginTop = '4px';
    this.historyEl = wrap;
    const fillColor = this.effectiveColors().fill;
    wrap.setAttribute('role', 'img');
    wrap.setAttribute(
      'aria-label',
      `${this.options.name} history — use the gear button to backfill a day`
    );
    const today = todayISO();
    const valueOn = (date: string): number | undefined => {
      const key = this.options.cadence === 'weekly' ? weekKeyOf(date) : date;
      if (date === today) {
        // A paused today (-1) stays paused in the view (D2 fix).
        return this.history[key] === -1 ? -1 : this.progress;
      }
      return this.history[key];
    };

    if (view === 'heatmap') {
      wrap.style.display = 'grid';
      wrap.style.gridTemplateColumns = 'repeat(12, 10px)';
      wrap.style.gap = '2px';
      wrap.style.justifyContent = 'center';
      const periods = parseLifePeriods(this.options.periodsRaw);
      for (let offset = 83; offset >= 0; offset--) {
        const date = this.dateDaysAgo(offset);
        const value = valueOn(date);
        // Display-only cell (gear modal owns backfill): not a tab stop
        // and not a sub-AA target, with the wrap carrying one label.
        const cell = this.doc().createElement('div');
        cell.dataset['historyCell'] = date;
        const outside = isOutsideLife(
          date,
          this.options.lifeFrom,
          this.options.lifeTo
        );
        const periodLabel = periodLabelOn(date, periods);
        const label = outside
          ? `${date}: outside ${periodLabel !== '' ? `(${periodLabel}) ` : ''}life range`
          : value === undefined
            ? `${date}: no entry`
            : value === -1
              ? `${date}: paused`
              : `${date}: ${value}`;
        cell.title =
          periodLabel !== '' && !outside ? `${label} · ${periodLabel}` : label;
        cell.style.width = '10px';
        cell.style.height = '10px';
        cell.style.backgroundColor = fillColor;
        const rawPct = percentOf(value ?? 0, this.effectiveTotal);
        const completionPct = this.options.invert ? 100 - rawPct : rawPct;
        cell.style.opacity = outside
          ? '0'
          : value === undefined
            ? '0.12'
            : value === -1
              ? '0.35'
              : `${0.25 + 0.75 * (completionPct / 100)}`;
        if (
          date === this.options.lifeFrom ||
          periods.some((p) => p.date === date)
        ) {
          cell.style.outline = '1px solid var(--interactive-accent, #4c6ef5)';
        }
        wrap.appendChild(cell);
      }
      // Ghost future cells (SOTA wave 4): next 7 days are previewed
      // inertly — never counted, clearly dashed as not-yet.
      for (let ahead = 1; ahead <= 7; ahead++) {
        const date = this.dateDaysAgo(-ahead);
        const ghost = this.doc().createElement('div');
        ghost.dataset['futureCell'] = date;
        ghost.title = `${date}: upcoming`;
        ghost.style.width = '10px';
        ghost.style.height = '10px';
        ghost.style.border = '1px dashed var(--text-muted, #999)';
        ghost.style.boxSizing = 'border-box';
        ghost.style.opacity = '0.45';
        wrap.appendChild(ghost);
      }
    } else {
      // chart: 14 vertical bars, today rightmost.
      wrap.style.display = 'flex';
      wrap.style.alignItems = 'flex-end';
      wrap.style.gap = '2px';
      wrap.style.height = '48px';
      for (let offset = 13; offset >= 0; offset--) {
        const date = this.dateDaysAgo(offset);
        const value = valueOn(date);
        const outside = isOutsideLife(
          date,
          this.options.lifeFrom,
          this.options.lifeTo
        );
        const bar = this.doc().createElement('div');
        bar.dataset['historyCell'] = date;
        const label = outside
          ? `${date}: outside life range`
          : value === undefined
            ? `${date}: no entry`
            : value === -1
              ? `${date}: paused`
              : `${date}: ${value}`;
        bar.title = label;
        bar.style.width = '10px';
        bar.style.backgroundColor = fillColor;
        bar.style.opacity = outside
          ? '0'
          : value === undefined
            ? '0.15'
            : value === -1
              ? '0.35'
              : '0.85';
        const rawChartPct = percentOf(
          value !== undefined && value >= 0 ? value : 0,
          this.effectiveTotal
        );
        bar.style.height = outside
          ? '0%'
          : `${Math.max(
              4,
              this.options.invert ? 100 - rawChartPct : rawChartPct
            )}%`;
        wrap.appendChild(bar);
      }
      for (let ahead = 1; ahead <= 7; ahead++) {
        const date = this.dateDaysAgo(-ahead);
        const ghost = this.doc().createElement('div');
        ghost.dataset['futureCell'] = date;
        ghost.title = `${date}: upcoming`;
        ghost.style.width = '10px';
        ghost.style.height = '100%';
        ghost.style.border = '1px dashed var(--text-muted, #999)';
        ghost.style.boxSizing = 'border-box';
        ghost.style.opacity = '0.45';
        wrap.appendChild(ghost);
      }
    }
    // History sits below the legend when present, else below warnings:
    // container children are [track, legend?, warning?, history?].
    containerEl.appendChild(wrap);
  }

  /**
   * Record one dated value (backfill semantics shared by the gear
   * modal): clamped, paused-aware, derived-today refused loudly,
   * today on manual bars also moves the live value.
   */
  private saveDatedValue(d: string, v: number, paused: boolean): void {
    if (this.isDerived && d === todayISO() && !paused) {
      new Notice(
        'Derived bars are read-only: today value comes from its source'
      );
      return;
    }
    const recorded = paused ? -1 : clampToTotal(v, this.effectiveTotal);
    // Weekly bars key history by Monday: normalize the picked date so
    // the value lands where rendering/streak actually look (R2 thesis).
    const dateKey = this.options.cadence === 'weekly' ? weekKeyOf(d) : d;
    void this.host.memory
      .recordProgress(this.memoryKey, dateKey, recorded, {
        graceDays: this.options.graceDays,
        total: this.effectiveTotal,
        cadence: this.options.cadence,
        invert: this.options.invert,
        sourceMode: this.options.sourceMode,
        name: this.options.name,
        initial: this.options.initialProgress,
        minimum: this.options.minimum,
        id: this.options.id === '' ? undefined : this.options.id,
        lifeFrom: this.options.lifeFrom,
        lifeTo: this.options.lifeTo,
      })
      .then(() => {
        this.history = recordHistoryValue(this.history, dateKey, recorded);
        if (dateKey === this.persistDate && !this.isDerived && !paused) {
          this.setProgress(recorded);
        } else {
          this.renderHistory();
          this.updateLegend();
        }
      })
      .catch(() => undefined); // store already logged the failure
  }

  /** Open the gear adjust modal (steppers, exact value, backfill, reset). */
  private openAdjust(date: string, value: number): void {
    if (this.host.app === undefined) {
      return;
    }
    const modal = new AdjustModal(
      this.host.app,
      this.options.name,
      date,
      value,
      this.options.increment,
      this.host.settings.enableResetOnRightClick,
      (d, v, paused) => {
        this.saveDatedValue(d, v, paused);
      },
      () => {
        this.resetProgress();
      }
    );
    modal.open();
  }

  /** Reflect `progress` into the DOM as the fill width percentage. */
  private applyFill(): void {
    if (this.fillEl === null) {
      return;
    }
    this.fillEl.style.width = `${this.displayPercent()}%`;
    const rounded = Math.round(this.progress);
    if (this.trackEl !== null) {
      this.trackEl.setAttribute('aria-valuemax', `${this.effectiveTotal}`);
      this.trackEl.setAttribute('aria-valuenow', `${rounded}`);
      this.trackEl.setAttribute(
        'aria-valuetext',
        `${rounded}/${this.effectiveTotal} (${Math.round(this.displayPercent())}%)`
      );
    }
    this.updateRegistry();
    this.updateLegend();
  }

  /**
   * Owner document/window of this bar's container (native-interface
   * popouts render in their own document — always create via the
   * element's own doc/win, never the global document).
   */
  private doc(): Document {
    return this.containerEl.ownerDocument ?? document;
  }

  private win(): Window {
    return this.doc().defaultView ?? window;
  }

  /** Honour the OS/browser reduced-motion preference (A11Y-REDUCED-MOTION). */
  private prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof this.win().matchMedia === 'function' &&
      this.win().matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  /**
   * Apply the width transition configured by the `animation` option.
   * The `wave` mode additionally tiles the embedded wave texture.
   */
  private applyTransition(el: HTMLElement): void {
    if (this.prefersReducedMotion()) {
      el.style.transition = 'none';
      return;
    }
    switch (this.options.animation) {
      case 'instant':
        el.style.transition = 'none';
        break;
      case 'wave':
        el.style.transition = `width ${this.options.transitionDuration} ease-in-out`;
        el.style.backgroundImage = `url("${waveImageUrl}")`;
        el.style.backgroundSize = '200% 200%';
        break;
      case 'smooth':
        el.style.transition = `width ${this.options.transitionDuration}`;
        break;
    }
  }

  /** Play a short wave sweep after a change, matching legacy behavior. */
  private playWaveFlourish(): void {
    if (
      this.fillEl === null ||
      this.options.animation !== 'wave' ||
      this.prefersReducedMotion()
    ) {
      return;
    }
    this.fillEl.style.animation = 'wave-animation 2s linear';
    const parsedSeconds = Number.parseFloat(this.options.transitionDuration);
    const delayMs =
      Number.isFinite(parsedSeconds) && parsedSeconds > 0
        ? parsedSeconds * 1000
        : DEFAULT_WAVE_ANIMATION_MS;
    setTimeout(() => {
      if (this.fillEl !== null) {
        this.fillEl.style.animation = 'none';
      }
    }, delayMs);
  }

  private updateLegend(): void {
    if (this.legendEl === null || this.options.legend === '') {
      return;
    }
    // Progress is already clamped to [0, total]; display it as an integer.
    const current = Math.round(this.progress);
    const withTerms = applyLegendTemplate(
      this.options.legend,
      current,
      this.effectiveTotal,
      {
        progressTerm: this.host.settings.progressTerm,
        totalTerm: this.host.settings.totalTerm,
      },
      this.displayPercent()
    );
    // Built-in computed terms (SOTA): {streak}, {pace}, {eta}, {perDay},
    // {trend7}, {trend30}, {perfect}.
    const today = todayISO();
    // Paused today (-1 in history) must not be overwritten by the
    // live progress merge, or the legend counts it as active (D2).
    const mergedHistory = {
      ...this.history,
      [this.persistDate]:
        this.history[this.persistDate] === -1 ? -1 : this.progress,
    };
    const streak = streakWithGrace(
      mergedHistory,
      this.options.cadence === 'weekly' ? weekKeyOf(today) : today,
      this.options.graceDays,
      this.options.cadence === 'weekly' ? 7 : 1,
      this.options.invert,
      this.effectiveTotal,
      parseVacationRanges(this.host.settings.vacationRanges),
      { from: this.options.lifeFrom, to: this.options.lifeTo },
      this.definitions
    );
    const expected = paceFraction(
      this.options.startDate,
      this.options.deadline,
      new Date()
    );
    const peers = ProgressBar.registry.get(this.notePath);
    const peerValues = peers === undefined ? [] : [...peers.values()];
    // Life window, mirroring the perfect-day export: bars outside
    // their life range today (ended or not yet started) do not gate
    // the verdict, on this surface either (dialectic R7 A7/T4).
    const livePeers = peerValues.filter((p) => {
      const { lifeFrom, lifeTo } = p.component.options;
      return (
        (lifeFrom === '' || lifeFrom <= today) &&
        (lifeTo === '' || lifeTo >= today)
      );
    });
    const minimumPeers = livePeers.filter((p) => p.minimum);
    const relevant = minimumPeers.length > 0 ? minimumPeers : livePeers;
    const perfect =
      relevant.length > 0 && relevant.every((p) => p.pct >= 100)
        ? 'perfect day'
        : '';
    const fmtTrend = (n: number): string => (n > 0 ? `+${n}%` : `${n}%`);
    const rendered = withTerms
      .split('{streak}')
      .join(`${streak}`)
      .split('{pace}')
      .join(paceLabel(this.displayPercent() / 100, expected))
      .split('{eta}')
      .join(
        this.options.invert
          ? ''
          : projectedEtaDate(
              mergedHistory,
              today,
              this.progress,
              this.effectiveTotal
            )
      )
      .split('{perDay}')
      .join(
        dailyNeeded(
          this.progress,
          this.effectiveTotal,
          this.options.deadline,
          today
        )
      )
      .split('{trend7}')
      .join(
        fmtTrend(
          trendDelta(
            mergedHistory,
            this.options.cadence === 'weekly' ? weekKeyOf(today) : today,
            7,
            this.effectiveTotal,
            this.options.cadence === 'weekly' ? 7 : 1
          )
        )
      )
      .split('{trend30}')
      .join(
        fmtTrend(
          trendDelta(
            mergedHistory,
            this.options.cadence === 'weekly' ? weekKeyOf(today) : today,
            30,
            this.effectiveTotal,
            this.options.cadence === 'weekly' ? 7 : 1
          )
        )
      )
      .split('{perfect}')
      .join(perfect)
      .split('{period}')
      .join(periodLabelOn(today, parseLifePeriods(this.options.periodsRaw)));
    this.legendEl.innerText = rendered;
    // Accessible name = rendered text, kept in sync on every change.
    this.trackEl?.setAttribute('aria-label', rendered);
  }

  // ------------------------------------------------------------------
  // Interactions
  // ------------------------------------------------------------------

  private registerEvents(): void {
    if (this.trackEl === null) {
      return;
    }
    // Left click increments; events are auto-released on unload.
    this.registerDomEvent(this.trackEl, 'click', (event: MouseEvent) => {
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        return;
      }
      if (event.button === 0) {
        this.incrementProgress();
      }
    });

    // Touch reset: long-press (600 ms) is the tactile equivalent of
    // right-click (critic M1). The trailing click is suppressed so a
    // reset is never immediately followed by an increment.
    const clearPressTimer = (): void => {
      if (this.pressTimer !== null) {
        clearTimeout(this.pressTimer);
        this.pressTimer = null;
      }
    };
    this.registerDomEvent(
      this.trackEl,
      'pointerdown',
      (event: PointerEvent) => {
        // Gear presses belong to the gear (dialectic G6): no drag
        // origin, no long-press timer from inside the button.
        if ((event.target as HTMLElement).closest?.('[data-gear-button]')) {
          return;
        }
        this.dragStartX = event.clientX;
        this.dragging = false;
        if (!this.host.settings.enableResetOnRightClick) {
          return;
        }
        // Long-press reset is a touch/pen gesture: mouse press-and-hold
        // must not surprise-reset (right-click already serves mouse).
        if (event.pointerType === 'mouse') {
          return;
        }
        clearPressTimer();
        this.pressTimer = setTimeout(() => {
          this.pressTimer = null;
          this.suppressNextClick = true;
          this.resetProgress();
        }, 600);
      }
    );
    // Drag-scrub (SOTA interaction): dragging across the track sets the
    // value by position; the trailing click is eaten, and scrubbing
    // cancels any pending long-press reset.
    this.registerDomEvent(
      this.trackEl,
      'pointermove',
      (event: PointerEvent) => {
        if ((event.target as HTMLElement).closest?.('[data-gear-button]')) {
          return;
        }
        if (
          this.dragStartX === null ||
          this.isDerived ||
          this.trackEl === null ||
          (event.buttons & 1) === 0
        ) {
          return;
        }
        if (Math.abs(event.clientX - this.dragStartX) <= 4) {
          return;
        }
        this.dragging = true;
        clearPressTimer();
        const rect = this.trackEl.getBoundingClientRect();
        if (rect.width <= 0) {
          return;
        }
        const fraction = Math.min(
          1,
          Math.max(0, (event.clientX - rect.left) / rect.width)
        );
        const value = this.options.invert
          ? this.effectiveTotal * (1 - fraction)
          : this.effectiveTotal * fraction;
        this.setProgress(value, { deferPersist: true });
      }
    );
    this.registerDomEvent(this.trackEl, 'pointerup', () => {
      if (this.dragging) {
        this.suppressNextClick = true;
      }
      this.dragging = false;
      this.dragStartX = null;
    });
    this.registerDomEvent(this.trackEl, 'pointerup', clearPressTimer);
    this.registerDomEvent(this.trackEl, 'pointerleave', clearPressTimer);
    this.registerDomEvent(this.trackEl, 'pointercancel', () => {
      this.dragging = false;
      this.dragStartX = null;
      clearPressTimer();
    });

    // Gear adjust (always available; reset inside honours the toggle).
    if (this.gearEl !== null) {
      this.registerDomEvent(this.gearEl, 'click', (event: MouseEvent) => {
        event.stopPropagation();
        this.openAdjust(todayISO(), this.progress);
      });
    }

    // Keyboard parity with pointer operation (slider pattern):
    // arrows step by `increment`, Enter/Space step forward, Home/End
    // jump to the bounds. preventDefault stops page scroll on Space.
    this.registerDomEvent(this.trackEl, 'keydown', (event: KeyboardEvent) => {
      // Keys pressed while focus is on the gear button (nested inside
      // the slider) must activate the BUTTON, not bubble into slider
      // stepping — Enter/Space open the modal, arrows stay inert (G6).
      if (event.target !== this.trackEl) {
        return;
      }
      const step = this.options.increment;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowUp':
          event.preventDefault();
          // Completion direction: inverted goals step the VALUE down.
          this.setProgress(
            clampToTotal(
              this.progress + (this.options.invert ? -step : step),
              this.effectiveTotal
            )
          );
          break;
        case 'ArrowLeft':
        case 'ArrowDown':
          event.preventDefault();
          this.setProgress(
            clampToTotal(
              this.progress + (this.options.invert ? step : -step),
              this.effectiveTotal
            )
          );
          break;
        case 'Home':
          event.preventDefault();
          // Home is a reset gesture: honour the same enable toggle as
          // right-click/long-press (critic M4) instead of bypassing it.
          if (this.host.settings.enableResetOnRightClick) {
            this.resetProgress(true);
          }
          break;
        case 'End':
          event.preventDefault();
          this.setProgress(this.options.invert ? 0 : this.effectiveTotal);
          break;
        case 'Enter':
        case ' ':
          event.preventDefault();
          this.incrementProgress();
          break;
        default:
          break;
      }
    });

    if (!this.host.settings.enableResetOnRightClick) {
      return;
    }
    this.registerDomEvent(this.trackEl, 'contextmenu', (event: MouseEvent) => {
      event.preventDefault();
      this.resetProgress();
    });
  }

  /** Advance completion by `increment` (never wraps to 0). */
  private incrementProgress(): void {
    if (this.options.invert) {
      this.setProgress(this.progress - this.options.increment);
      return;
    }
    this.setProgress(
      nextProgressAfterClick(
        this.progress,
        this.options.increment,
        this.effectiveTotal
      )
    );
  }

  /**
   * Reset today's progress to zero, with an Undo notice: a stray
   * right-click must not be unrecoverable (UX audit FLOW-UNDO).
   * The keyboard Home key routes here too, so it inherits the undo;
   * for keyboard resets the Undo button receives focus immediately —
   * tabbing across the whole app shell to find a toast is not a
   * reachable path within the notice timeout (critic M2). Pointer
   * resets never steal focus.
   */
  private resetProgress(fromKeyboard = false): void {
    // Derived bars are read-only (M2): a reset gesture must not claim
    // a reset happened — no Notice, no Undo, no focus theft. A dead
    // bar (unloaded) likewise stays silent instead of claiming a
    // reset it will not persist (R9 Claim 3).
    if (this.isDerived || this.cancelled) {
      return;
    }
    const previous = this.progress;
    const target = this.options.invert ? this.effectiveTotal : 0;
    if (previous === target) {
      return;
    }
    this.setProgress(target);
    const notice = new Notice(
      `Progress reset to ${target} (${this.options.name})`,
      15000
    );
    const undoButton = this.doc().createElement('button');
    undoButton.textContent = 'Undo';
    undoButton.className = 'progress-bar-undo';
    undoButton.setAttribute('aria-label', `Undo reset of ${this.options.name}`);
    notice.noticeEl.appendChild(undoButton);
    // Repo rule: DOM events via registerDomEvent, never raw listeners.
    this.registerDomEvent(undoButton, 'click', () => {
      if (this.cancelled) {
        // Honest Undo after unload (R9 Claim 3): the guarded
        // setProgress would silently drop the restore — say so
        // instead of pretending the reset was undone.
        new Notice(
          `Bar closed — reset of ${this.options.name} was not undone`,
          8000
        );
        notice.hide();
        return;
      }
      this.setProgress(previous);
      notice.hide();
    });
    if (fromKeyboard) {
      undoButton.focus();
    }
  }

  /** Single funnel for state changes: update memory, then reflect in DOM. */
  private setProgress(value: number, opts?: { deferPersist?: boolean }): void {
    // Derived bars (time/tasks/property) are read-only projections of
    // their source; clicks and keys never write over the source data.
    // A dead bar (unloaded mid-modal-save) must not repaint or persist
    // again — recordProgress in saveDatedValue already landed the
    // user's dated value before this point (R8 T5).
    if (this.isDerived || this.cancelled) {
      return;
    }
    // Every funnel caller clamps here, once: no path (clicks, keys,
    // backfill, undo) can store or display a value outside [0, total].
    this.progress = clampToTotal(value, this.effectiveTotal);
    this.history = recordHistoryValue(
      this.history,
      this.persistDate,
      this.progress
    );
    this.applyFill();
    this.renderHistory();
    this.playWaveFlourish();
    void this.persistProgress(this.progress, opts?.deferPersist ?? false);
  }

  /**
   * Persist now, or trailing-debounce during drag-scrub: each save
   * rotates backups and verifies, so a pointermove storm must not
   * become a write storm. An immediate persist cancels any pending
   * deferred write (its value is already superseded).
   */
  private persistProgress(value: number, defer = false): Promise<void> {
    if (defer) {
      this.pendingPersistValue = value;
      if (this.persistTimer !== null) {
        clearTimeout(this.persistTimer);
      }
      this.persistTimer = setTimeout(() => {
        this.persistTimer = null;
        const pending = this.pendingPersistValue;
        this.pendingPersistValue = null;
        if (pending !== null) {
          void this.writePersisted(pending);
        }
      }, 250);
      return Promise.resolve();
    }
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
      this.pendingPersistValue = null;
    }
    return this.writePersisted(value);
  }

  private writePersisted(value: number): Promise<void> {
    return this.host.memory
      .recordProgress(this.memoryKey, this.persistDate, value, {
        graceDays: this.options.graceDays,
        total: this.effectiveTotal,
        cadence: this.options.cadence,
        invert: this.options.invert,
        sourceMode: this.options.sourceMode,
        name: this.options.name,
        initial: this.options.initialProgress,
        minimum: this.options.minimum,
        id: this.options.id === '' ? undefined : this.options.id,
        lifeFrom: this.options.lifeFrom,
        lifeTo: this.options.lifeTo,
      })
      .then(() => {
        this.host.onProgressRecorded?.();
        // Optional frontmatter write-back (cross-note tracking): the
        // target note's property mirrors this bar's live value.
        if (
          this.options.writeProgressTo !== '' &&
          this.host.writePropertyValue
        ) {
          void this.host
            .writePropertyValue(
              this.sourceNotePath,
              this.options.writeProgressTo,
              value
            )
            .catch((error: unknown) => {
              console.error(
                '[progress-bar-plugin] Failed to write back progress:',
                error
              );
            });
        }
        // Status transitions (Reading-Goal pattern): threshold label
        // written to the status property on every manual change. Below
        // the lowest threshold statusForPercent returns '' — write it
        // anyway so the property mirrors live state instead of keeping
        // a stale label forever (dialectic R7 A4). With zero valid
        // rules the '' would wipe the property on every change: never
        // write then; resolveBarOptions already warns (R8 D4).
        if (
          this.options.statusTo !== '' &&
          this.options.statusRulesRaw !== '' &&
          hasValidStatusRule(this.options.statusRulesRaw) &&
          this.host.writePropertyValue
        ) {
          const label = statusForPercent(
            this.displayPercent(),
            this.options.statusRulesRaw
          );
          void this.host
            .writePropertyValue(
              this.sourceNotePath,
              this.options.statusTo,
              label
            )
            .catch((error: unknown) => {
              console.error(
                '[progress-bar-plugin] Failed to write status:',
                error
              );
            });
        }
      })
      .catch((error: unknown) => {
        console.error('[progress-bar-plugin] Failed to save progress:', error);
      });
  }
}
