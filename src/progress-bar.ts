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
  nextProgressAfterClick,
  paceFraction,
  paceLabel,
  percentOf,
  recordHistoryValue,
  resolveBarOptions,
  streakWithGrace,
  timeFraction,
  todayISO,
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
}

/** Modal asking for one backfillable day value (history cell click). */
class BackfillModal extends Modal {
  constructor(
    app: ConstructorParameters<typeof Modal>[0],
    private readonly initialDate: string,
    private readonly initialValue: number,
    private readonly onSave: (date: string, value: number) => void
  ) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: 'Backfill progress' });
    const dateInput = contentEl.createEl('input', {
      type: 'date',
      value: this.initialDate,
    });
    const valueInput = contentEl.createEl('input', {
      type: 'number',
      value: String(this.initialValue),
    });
    valueInput.setAttribute('aria-label', 'Progress value for this day');
    const saveButton = contentEl.createEl('button', {
      text: 'Save',
      cls: 'mod-cta',
    });
    // Modal does not extend Component (no registerDomEvent in the API),
    // so modal-internal listeners use addEventListener directly.
    saveButton.addEventListener('click', () => {
      const date = dateInput.value;
      const value = Number.parseInt(valueInput.value, 10);
      if (
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(value) &&
        value >= 0
      ) {
        this.onSave(date, value);
      }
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
  /** Total actually used for percentages (tasks mode: live count). */
  private effectiveTotal: number;
  /** Recorded day history (today merged in-memory on change). */
  private history: Record<string, number> = {};
  /** Runtime warnings (derived-source failures) shown like parse warnings. */
  private runtimeWarnings: string[] = [];
  /** Pending long-press (touch reset) timer; null when not pressing. */
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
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
    this.progress = clampToTotal(
      await this.loadInitialProgress(),
      this.options.total
    );
    this.render();
    this.registerEvents();
  }

  /** Stable persistence key: one bar is scoped to one note. */
  private get memoryKey(): string {
    return `${this.notePath}-${this.options.name}`;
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
    const entry = data[this.memoryKey];
    this.history = entry?.history ?? {};
    if (this.options.sourceMode !== 'manual') {
      return this.loadDerivedProgress();
    }
    if (entry?.date === todayISO()) {
      return entry.progress;
    }
    return this.options.initialProgress;
  }

  /** Live value for derived bars; today's snapshot joins the history. */
  private async loadDerivedProgress(): Promise<number> {
    const options = this.options;
    let derived = options.initialProgress;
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
          (await this.host.readNoteContent?.(this.notePath)) ?? '';
        const counts = countTasks(content, options.taskFilter);
        this.effectiveTotal = counts.total > 0 ? counts.total : options.total;
        derived = counts.done;
        break;
      }
      case 'property': {
        const raw =
          options.propertyName === ''
            ? undefined
            : await this.host.getPropertyValue?.(
                this.notePath,
                options.propertyName
              );
        const numeric =
          typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? ''));
        if (Number.isFinite(numeric)) {
          derived = numeric;
        } else {
          this.runtimeWarnings.push(
            `property "${options.propertyName}" is missing or not numeric`
          );
        }
        break;
      }
      case 'manual':
        break;
    }
    const clamped = clampToTotal(derived, this.effectiveTotal);
    // Snapshot today's derived value so streaks/history stay truthful
    // across renders without any user interaction.
    void this.host.memory.recordProgress(this.memoryKey, todayISO(), clamped);
    this.history = recordHistoryValue(this.history, todayISO(), clamped);
    return clamped;
  }

  /** Dark-theme color pair when the OS/browser prefers dark. */
  private effectiveColors(): { fill: string; track: string } {
    const dark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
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
    const trackEl = document.createElement('div');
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

    this.fillEl = document.createElement('div');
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
      const marker = document.createElement('div');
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

    containerEl.appendChild(trackEl);

    if (this.options.legend !== '') {
      this.legendEl = document.createElement('div');
      this.legendEl.style.fontSize = this.options.legendFontSize;
      this.legendEl.style.textAlign = 'center';
      // Announce value changes to assistive tech (PERF-PROGRESS-A11Y).
      this.legendEl.setAttribute('aria-live', 'polite');
      containerEl.appendChild(this.legendEl);
    }

    // Surface malformed source inline instead of silently rendering a
    // wrong bar (UX audit STATE-ERROR-COPY): e.g. a `totla:` typo.
    const allWarnings = [...this.options.warnings, ...this.runtimeWarnings];
    if (allWarnings.length > 0) {
      const warningEl = document.createElement('div');
      warningEl.className = 'progress-bar-warning';
      warningEl.style.fontSize = '0.85em';
      warningEl.textContent = `Progress bar: ${allWarnings.join('; ')}`;
      containerEl.appendChild(warningEl);
    }

    this.renderHistory();
    this.applyFill();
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
    const wrap = document.createElement('div');
    wrap.dataset['historyView'] = view;
    wrap.style.marginTop = '4px';
    this.historyEl = wrap;
    const fillColor = this.effectiveColors().fill;
    const today = todayISO();
    const valueOn = (date: string): number | undefined =>
      date === today ? this.progress : this.history[date];

    if (view === 'heatmap') {
      wrap.style.display = 'grid';
      wrap.style.gridTemplateColumns = 'repeat(12, 10px)';
      wrap.style.gap = '2px';
      wrap.style.justifyContent = 'center';
      for (let offset = 83; offset >= 0; offset--) {
        const date = this.dateDaysAgo(offset);
        const value = valueOn(date);
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.dataset['historyCell'] = date;
        const label =
          value === undefined ? `${date}: no entry` : `${date}: ${value}`;
        cell.title = label;
        cell.setAttribute('aria-label', `${label} — click to backfill`);
        cell.style.width = '10px';
        cell.style.height = '10px';
        cell.style.padding = '0';
        cell.style.border = 'none';
        cell.style.backgroundColor = fillColor;
        cell.style.opacity =
          value === undefined
            ? '0.12'
            : `${0.25 + 0.75 * (percentOf(value, this.effectiveTotal) / 100)}`;
        this.registerDomEvent(cell, 'click', () => {
          this.openBackfill(date, value ?? 0);
        });
        wrap.appendChild(cell);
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
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.dataset['historyCell'] = date;
        const label =
          value === undefined ? `${date}: no entry` : `${date}: ${value}`;
        bar.title = label;
        bar.setAttribute('aria-label', `${label} — click to backfill`);
        bar.style.width = '10px';
        bar.style.padding = '0';
        bar.style.border = 'none';
        bar.style.backgroundColor = fillColor;
        bar.style.opacity = value === undefined ? '0.15' : '0.85';
        bar.style.height = `${Math.max(
          4,
          percentOf(value ?? 0, this.effectiveTotal)
        )}%`;
        this.registerDomEvent(bar, 'click', () => {
          this.openBackfill(date, value ?? 0);
        });
        wrap.appendChild(bar);
      }
    }
    // History sits below the legend when present, else below warnings:
    // container children are [track, legend?, warning?, history?].
    containerEl.appendChild(wrap);
  }

  /** Open the backfill modal for one day; save refreshes history. */
  private openBackfill(date: string, value: number): void {
    if (this.host.app === undefined) {
      return;
    }
    const modal = new BackfillModal(this.host.app, date, value, (d, v) => {
      void this.host.memory.recordProgress(this.memoryKey, d, v).then(() => {
        this.history = recordHistoryValue(this.history, d, v);
        if (d === todayISO() && !this.isDerived) {
          this.setProgress(v);
        } else {
          this.renderHistory();
          this.updateLegend();
        }
      });
    });
    modal.open();
  }

  /** Reflect `progress` into the DOM as the fill width percentage. */
  private applyFill(): void {
    if (this.fillEl === null) {
      return;
    }
    this.fillEl.style.width = `${percentOf(
      this.progress,
      this.effectiveTotal
    )}%`;
    const rounded = Math.round(this.progress);
    if (this.trackEl !== null) {
      this.trackEl.setAttribute('aria-valuemax', `${this.effectiveTotal}`);
      this.trackEl.setAttribute('aria-valuenow', `${rounded}`);
      this.trackEl.setAttribute(
        'aria-valuetext',
        `${rounded}/${this.effectiveTotal} (${Math.round(
          percentOf(this.progress, this.effectiveTotal)
        )}%)`
      );
    }
    this.updateLegend();
  }

  /** Honour the OS/browser reduced-motion preference (A11Y-REDUCED-MOTION). */
  private prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
      }
    );
    // Built-in computed terms (SOTA): {streak} and {pace}.
    const today = todayISO();
    const streak = streakWithGrace(
      { ...this.history, [today]: this.progress },
      today,
      this.options.graceDays
    );
    const expected = paceFraction(
      this.options.startDate,
      this.options.deadline,
      new Date()
    );
    const rendered = withTerms
      .split('{streak}')
      .join(`${streak}`)
      .split('{pace}')
      .join(
        paceLabel(percentOf(this.progress, this.effectiveTotal) / 100, expected)
      );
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
    this.registerDomEvent(this.trackEl, 'pointerdown', () => {
      if (!this.host.settings.enableResetOnRightClick) {
        return;
      }
      clearPressTimer();
      this.pressTimer = setTimeout(() => {
        this.pressTimer = null;
        this.suppressNextClick = true;
        this.resetProgress();
      }, 600);
    });
    this.registerDomEvent(this.trackEl, 'pointerup', clearPressTimer);
    this.registerDomEvent(this.trackEl, 'pointerleave', clearPressTimer);
    this.registerDomEvent(this.trackEl, 'pointercancel', clearPressTimer);

    // Keyboard parity with pointer operation (slider pattern):
    // arrows step by `increment`, Enter/Space step forward, Home/End
    // jump to the bounds. preventDefault stops page scroll on Space.
    this.registerDomEvent(this.trackEl, 'keydown', (event: KeyboardEvent) => {
      const step = this.options.increment;
      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowUp':
          event.preventDefault();
          this.setProgress(
            clampToTotal(this.progress + step, this.options.total)
          );
          break;
        case 'ArrowLeft':
        case 'ArrowDown':
          event.preventDefault();
          this.setProgress(
            clampToTotal(this.progress - step, this.options.total)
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
          this.setProgress(this.options.total);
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

  /** Advance by `increment`, clamped at the total (never wraps to 0). */
  private incrementProgress(): void {
    this.setProgress(
      nextProgressAfterClick(
        this.progress,
        this.options.increment,
        this.options.total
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
    const previous = this.progress;
    if (previous === 0) {
      return;
    }
    this.setProgress(0);
    const notice = new Notice(
      `Progress reset to 0 (${this.options.name})`,
      15000
    );
    const undoButton = document.createElement('button');
    undoButton.textContent = 'Undo';
    undoButton.className = 'progress-bar-undo';
    undoButton.setAttribute('aria-label', `Undo reset of ${this.options.name}`);
    notice.noticeEl.appendChild(undoButton);
    // Repo rule: DOM events via registerDomEvent, never raw listeners.
    this.registerDomEvent(undoButton, 'click', () => {
      this.setProgress(previous);
      notice.hide();
    });
    if (fromKeyboard) {
      undoButton.focus();
    }
  }

  /** Single funnel for state changes: update memory, then reflect in DOM. */
  private setProgress(value: number): void {
    // Derived bars (time/tasks/property) are read-only projections of
    // their source; clicks and keys never write over the source data.
    if (this.isDerived) {
      return;
    }
    this.progress = value;
    this.history = recordHistoryValue(this.history, todayISO(), value);
    this.applyFill();
    this.playWaveFlourish();
    void this.persistProgress(value);
  }

  private persistProgress(value: number): Promise<void> {
    return this.host.memory
      .recordProgress(this.memoryKey, todayISO(), value)
      .catch((error: unknown) => {
        console.error('[progress-bar-plugin] Failed to save progress:', error);
      });
  }
}
