/**
 * Global settings tab.
 *
 * Every input is validated before touching state: numeric fields fall back to
 * their previous value instead of persisting `NaN` (a legacy bug), and the
 * animation dropdown only accepts known modes.
 */

import {
  PluginSettingTab,
  Setting,
  type SettingDefinitionItem,
} from 'obsidian';
import { type App } from 'obsidian';
import {
  ANIMATION_MODES,
  HISTORY_VIEWS,
  type AnimationMode,
  type HistoryView,
  isAnimationMode,
  isHistoryView,
} from './types';
import { isValidCssColor, parseIntSafe } from './utils';
// Type-only: avoids a runtime circular dependency with the entry point.
import type ProgressBarsPlugin from './main';

/** Capitalized display labels for the animation dropdown. */
const ANIMATION_LABELS: Record<AnimationMode, string> = {
  instant: 'Instant',
  smooth: 'Smooth',
  wave: 'Wave',
};

/** Capitalized display labels for the history view dropdown. */
const HISTORY_VIEW_LABELS: Record<HistoryView, string> = {
  none: 'None',
  heatmap: 'Heatmap (12 weeks)',
  chart: 'Chart (14 days)',
};

/**
 * Validators for the free-text CSS fields (UX audit FORM-INLINE-VALIDATION).
 * Previously colors/durations were persisted verbatim (`notacolor`
 * reached data.json) while invalid totals were silently dropped with
 * the offending text left in the field — the visible value and the
 * stored value diverged without any feedback.
 */
function isCssColor(value: string): boolean {
  const v = value.trim();
  if (v === '') return false;
  // Pure forms first (deterministic in every DOM implementation —
  // happy-dom's CSS.supports accepts unknown bare idents such as
  // "notacolor", Chromium correctly rejects them; never rely on it
  // for plain identifiers).
  if (isValidCssColor(v)) {
    return true;
  }
  if (/^[a-z-]+$/i.test(v)) {
    return false; // bare identifier that is not a known color keyword
  }
  try {
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
      return CSS.supports('color', v);
    }
  } catch {
    return false;
  }
  return false;
}

function isCssDuration(value: string): boolean {
  return /^\d+(?:\.\d+)?(?:ms|s)$/.test(value.trim());
}

function isCssFontSize(value: string): boolean {
  return /^\d+(?:\.\d+)?(?:px|em|rem|pt|%)$/.test(value.trim());
}

function isLegendTerm(value: string): boolean {
  const v = value.trim();
  return v !== '' && !/[\s{}]/.test(v);
}

function isPositiveTotal(value: string): boolean {
  // Strict digits only: parseIntSafe("10abc") === 10 would persist 10
  // while the field still shows "10abc" (visible ≠ persisted, M4).
  if (!/^\d+$/.test(value.trim())) {
    return false;
  }
  const parsed = parseIntSafe(value);
  return parsed !== undefined && parsed > 0;
}

/** Settings tab listing every option plus inline usage documentation. */
export class ProgressBarSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: ProgressBarsPlugin
  ) {
    super(app, plugin);
  }

  override display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl('h2', { text: 'Interactive Progress Bar Settings' });

    this.addTextTermSetting();
    this.addTotalTermSetting();
    this.addBarColorSetting();
    this.addBackgroundColorSetting();
    this.addAnimationSetting();
    this.addTransitionDurationSetting();
    this.addLegendFontSizeSetting();
    this.addTotalValueSetting();
    this.addResetToggleSetting();
    this.addHistoryViewSetting();
    this.addGraceDaysSetting();
    this.addVacationRangesSetting();
    this.addLensSettings();

    containerEl.createEl('hr');
    this.renderDocumentation();
  }

  // ------------------------------------------------------------------
  // Individual settings
  // ------------------------------------------------------------------

  private async persist(): Promise<void> {
    await this.plugin.saveSettings();
  }

  /**
   * On blur, an invalid field value is replaced by the still-valid
   * stored value and marked aria-invalid, so what the user sees is
   * always what is persisted (no silent divergence). Typing is never
   * interrupted: validation only runs on blur.
   */
  private attachBlurValidation(
    inputEl: HTMLInputElement,
    isValid: (value: string) => boolean,
    validValue: () => string
  ): void {
    inputEl.addEventListener('blur', () => {
      if (isValid(inputEl.value)) {
        inputEl.removeAttribute('aria-invalid');
        inputEl.removeAttribute('title');
        return;
      }
      inputEl.value = validValue();
      inputEl.setAttribute('aria-invalid', 'true');
      inputEl.setAttribute('title', 'Invalid value — previous value restored');
    });
    inputEl.addEventListener('input', () => {
      inputEl.removeAttribute('aria-invalid');
      inputEl.removeAttribute('title');
    });
    inputEl.addEventListener('focus', () => {
      inputEl.removeAttribute('aria-invalid');
      inputEl.removeAttribute('title');
    });
  }

  private addTextTermSetting(): void {
    new Setting(this.containerEl)
      .setName('Progress Term')
      .setDesc(
        'Placeholder replaced by the current progress inside legend texts.'
      )
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isLegendTerm,
          () => this.plugin.settings.progressTerm
        );
        return text
          .setPlaceholder('current_progress')
          .setValue(this.plugin.settings.progressTerm)
          .onChange((value) => {
            if (!isLegendTerm(value)) {
              return;
            }
            this.plugin.settings.progressTerm = value;
            void this.persist();
          });
      });
  }

  private addTotalTermSetting(): void {
    new Setting(this.containerEl)
      .setName('Total Term')
      .setDesc('Placeholder replaced by the total inside legend texts.')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isLegendTerm,
          () => this.plugin.settings.totalTerm
        );
        return text
          .setPlaceholder('total')
          .setValue(this.plugin.settings.totalTerm)
          .onChange((value) => {
            if (!isLegendTerm(value)) {
              return;
            }
            this.plugin.settings.totalTerm = value;
            void this.persist();
          });
      });
  }

  private addBarColorSetting(): void {
    new Setting(this.containerEl)
      .setName('Default Bar Color')
      .setDesc('Default fill color of the progress bar.')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isCssColor,
          () => this.plugin.settings.barColor
        );
        return text
          .setPlaceholder('#4caf50')
          .setValue(this.plugin.settings.barColor)
          .onChange((value) => {
            if (!isCssColor(value)) {
              return;
            }
            this.plugin.settings.barColor = value;
            void this.persist();
          });
      });
  }

  private addBackgroundColorSetting(): void {
    new Setting(this.containerEl)
      .setName('Default Background Color')
      .setDesc('Default track color behind the bar fill.')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isCssColor,
          () => this.plugin.settings.backgroundColor
        );
        return text
          .setPlaceholder('#e0e0e0')
          .setValue(this.plugin.settings.backgroundColor)
          .onChange((value) => {
            if (!isCssColor(value)) {
              return;
            }
            this.plugin.settings.backgroundColor = value;
            void this.persist();
          });
      });
  }

  private addAnimationSetting(): void {
    new Setting(this.containerEl)
      .setName('Animation Type')
      .setDesc('Default animation applied to width changes.')
      .addDropdown((dropdown) => {
        for (const mode of ANIMATION_MODES) {
          dropdown.addOption(mode, ANIMATION_LABELS[mode]);
        }
        return dropdown
          .setValue(this.plugin.settings.animation)
          .onChange((value) => {
            if (!isAnimationMode(value)) {
              return;
            }
            this.plugin.settings.animation = value;
            void this.persist();
          });
      });
  }

  private addTransitionDurationSetting(): void {
    new Setting(this.containerEl)
      .setName('Transition Duration')
      .setDesc('CSS duration of the transition animation (e.g. "0.5s").')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isCssDuration,
          () => this.plugin.settings.transitionDuration
        );
        return text
          .setPlaceholder('0.5s')
          .setValue(this.plugin.settings.transitionDuration)
          .onChange((value) => {
            if (!isCssDuration(value)) {
              return;
            }
            this.plugin.settings.transitionDuration = value;
            void this.persist();
          });
      });
  }

  private addLegendFontSizeSetting(): void {
    new Setting(this.containerEl)
      .setName('Legend Font Size')
      .setDesc('Font size of the legend text (e.g. "0.8em").')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isCssFontSize,
          () => this.plugin.settings.legendFontSize
        );
        return text
          .setPlaceholder('0.8em')
          .setValue(this.plugin.settings.legendFontSize)
          .onChange((value) => {
            if (!isCssFontSize(value)) {
              return;
            }
            this.plugin.settings.legendFontSize = value;
            void this.persist();
          });
      });
  }

  private addTotalValueSetting(): void {
    new Setting(this.containerEl)
      .setName('Total Value')
      .setDesc('Default value representing 100% of the bar.')
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isPositiveTotal,
          () => `${this.plugin.settings.total}`
        );
        return text
          .setPlaceholder('100')
          .setValue(`${this.plugin.settings.total}`)
          .onChange((value) => {
            if (!isPositiveTotal(value)) {
              return; // Keep the previous valid total instead of storing NaN.
            }
            this.plugin.settings.total = parseIntSafe(value) ?? 100;
            void this.persist();
          });
      });
  }

  private addResetToggleSetting(): void {
    new Setting(this.containerEl)
      .setName('Enable Reset on Right Click')
      .setDesc(
        'Allow resetting a progress bar to zero with a right-click, long-press, or the Home key.'
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.enableResetOnRightClick)
          .onChange((value) => {
            this.plugin.settings.enableResetOnRightClick = value;
            void this.persist();
          })
      );
  }

  private addHistoryViewSetting(): void {
    new Setting(this.containerEl)
      .setName('Default History View')
      .setDesc(
        'Longitudinal view drawn under bars by default (per-bar historyView overrides).'
      )
      .addDropdown((dropdown) => {
        for (const view of HISTORY_VIEWS) {
          dropdown.addOption(view, HISTORY_VIEW_LABELS[view]);
        }
        return dropdown
          .setValue(this.plugin.settings.historyView)
          .onChange((value) => {
            if (!isHistoryView(value)) {
              return;
            }
            this.plugin.settings.historyView = value;
            void this.persist();
          });
      });
  }

  private addGraceDaysSetting(): void {
    const isGraceDays = (value: string): boolean => /^\d+$/.test(value.trim());
    new Setting(this.containerEl)
      .setName('Default Grace Days')
      .setDesc(
        'Missed days tolerated inside a {streak} before it breaks (0 = strict).'
      )
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isGraceDays,
          () => `${this.plugin.settings.graceDays}`
        );
        return text
          .setPlaceholder('0')
          .setValue(`${this.plugin.settings.graceDays}`)
          .onChange((value) => {
            const parsed = parseIntSafe(value);
            if (parsed === undefined || parsed < 0) {
              return;
            }
            this.plugin.settings.graceDays = parsed;
            void this.persist();
          });
      });
  }

  private addVacationRangesSetting(): void {
    const isVacationRanges = (value: string): boolean => {
      const v = value.trim();
      if (v === '') {
        return true;
      }
      return v.split(',').every((part) => {
        const m = /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(
          part
        );
        return (
          m !== null && m[1] !== undefined && m[2] !== undefined && m[1] <= m[2]
        );
      });
    };
    new Setting(this.containerEl)
      .setName('Vacation Periods')
      .setDesc(
        'Global streak-neutral windows, e.g. 2026-12-24:2027-01-02,2026-08-01:2026-08-14 (YYYY-MM-DD:YYYY-MM-DD).'
      )
      .addText((text) => {
        this.attachBlurValidation(
          text.inputEl,
          isVacationRanges,
          () => this.plugin.settings.vacationRanges
        );
        return text
          .setPlaceholder('2026-12-24:2027-01-02')
          .setValue(this.plugin.settings.vacationRanges)
          .onChange((value) => {
            if (!isVacationRanges(value)) {
              return;
            }
            this.plugin.settings.vacationRanges = value;
            void this.persist();
          });
      });
  }

  private addLensSettings(): void {
    new Setting(this.containerEl)
      .setName('Lens Folder')
      .setDesc(
        'Notes in this folder get an auto-attached progress bar from frontmatter (empty = off).'
      )
      .addText((text) =>
        text
          .setPlaceholder('Books')
          .setValue(this.plugin.settings.lensFolder)
          .onChange((value) => {
            this.plugin.settings.lensFolder = value.trim().replace(/\/+$/, '');
            void this.persist();
          })
      );
    new Setting(this.containerEl)
      .setName('Lens Done Property')
      .setDesc('Frontmatter property read as the lens bar value.')
      .addText((text) =>
        text
          .setPlaceholder('done')
          .setValue(this.plugin.settings.lensDoneProperty)
          .onChange((value) => {
            if (!isLegendTerm(value)) {
              return;
            }
            this.plugin.settings.lensDoneProperty = value;
            void this.persist();
          })
      );
    new Setting(this.containerEl)
      .setName('Lens Total Property')
      .setDesc('Frontmatter property read as the lens bar total (100% value).')
      .addText((text) =>
        text
          .setPlaceholder('total')
          .setValue(this.plugin.settings.lensTotalProperty)
          .onChange((value) => {
            if (!isLegendTerm(value)) {
              return;
            }
            this.plugin.settings.lensTotalProperty = value;
            void this.persist();
          })
      );
  }

  /**
   * Declarative settings (Obsidian 1.13+): same fields, searchable in
   * Settings search. `display()` above remains the fallback renderer
   * for older versions and keeps the blur-validation behaviour there;
   * validators below mirror it for the declarative surface.
   */
  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: 'Progress Term',
        desc: 'Placeholder replaced by the current progress inside legend texts.',
        control: {
          type: 'text',
          key: 'progressTerm',
          placeholder: 'current_progress',
          validate: (v: string) =>
            isLegendTerm(v)
              ? undefined
              : 'Enter a single term without spaces or braces.',
        },
      },
      {
        name: 'Total Term',
        desc: 'Placeholder replaced by the total inside legend texts.',
        control: {
          type: 'text',
          key: 'totalTerm',
          placeholder: 'total',
          validate: (v: string) =>
            isLegendTerm(v)
              ? undefined
              : 'Enter a single term without spaces or braces.',
        },
      },
      {
        name: 'Default Bar Color',
        desc: 'Default fill color of the progress bar.',
        control: {
          type: 'color',
          key: 'barColor',
          validate: (v: string) =>
            isCssColor(v) ? undefined : 'Enter a valid CSS color.',
        },
      },
      {
        name: 'Default Background Color',
        desc: 'Default track color behind the bar fill.',
        control: {
          type: 'color',
          key: 'backgroundColor',
          validate: (v: string) =>
            isCssColor(v) ? undefined : 'Enter a valid CSS color.',
        },
      },
      {
        name: 'Animation Type',
        desc: 'Default animation applied to width changes.',
        control: {
          type: 'dropdown',
          key: 'animation',
          options: { instant: 'Instant', smooth: 'Smooth', wave: 'Wave' },
        },
      },
      {
        name: 'Transition Duration',
        desc: 'CSS duration of the transition animation (e.g. "0.5s").',
        control: {
          type: 'text',
          key: 'transitionDuration',
          placeholder: '0.5s',
          validate: (v: string) =>
            isCssDuration(v)
              ? undefined
              : 'Enter a CSS duration like 0.5s or 200ms.',
        },
      },
      {
        name: 'Legend Font Size',
        desc: 'Font size of the legend text (e.g. "0.8em").',
        control: {
          type: 'text',
          key: 'legendFontSize',
          placeholder: '0.8em',
          validate: (v: string) =>
            isCssFontSize(v)
              ? undefined
              : 'Enter a CSS font size like 0.8em or 14px.',
        },
      },
      {
        name: 'Total Value',
        desc: 'Default value representing 100% of the bar.',
        control: {
          type: 'number',
          key: 'total',
          min: 1,
          step: 1,
          validate: (v: number) =>
            Number.isInteger(v) && v > 0
              ? undefined
              : 'Enter a positive whole number.',
        },
      },
      {
        name: 'Enable Reset on Right Click',
        desc: 'Allow resetting a progress bar to zero with a right-click, long-press, or the Home key.',
        control: { type: 'toggle', key: 'enableResetOnRightClick' },
      },
      {
        name: 'Default History View',
        desc: 'Longitudinal view drawn under bars by default (per-bar historyView overrides).',
        control: {
          type: 'dropdown',
          key: 'historyView',
          options: {
            none: 'None',
            heatmap: 'Heatmap (12 weeks)',
            chart: 'Chart (14 days)',
          },
        },
      },
      {
        name: 'Default Grace Days',
        desc: 'Missed days tolerated inside a {streak} before it breaks (0 = strict).',
        control: {
          type: 'number',
          key: 'graceDays',
          min: 0,
          step: 1,
          validate: (v: number) =>
            Number.isInteger(v) && v >= 0
              ? undefined
              : 'Enter 0 or a positive whole number.',
        },
      },
      {
        name: 'Vacation Periods',
        desc: 'Global streak-neutral windows, e.g. 2026-12-24:2027-01-02 (YYYY-MM-DD:YYYY-MM-DD).',
        control: {
          type: 'text',
          key: 'vacationRanges',
          placeholder: '2026-12-24:2027-01-02',
          validate: (v: string) => {
            const trimmed = v.trim();
            if (trimmed === '') return undefined;
            const valid = trimmed.split(',').every((part) => {
              const m =
                /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(
                  part
                );
              return m !== null && (m[1] ?? '') <= (m[2] ?? '');
            });
            return valid
              ? undefined
              : 'Use YYYY-MM-DD:YYYY-MM-DD ranges separated by commas.';
          },
        },
      },
      {
        name: 'Lens Folder',
        desc: 'Notes in this folder get an auto-attached progress bar from frontmatter (empty = off).',
        control: { type: 'folder', key: 'lensFolder' },
      },
      {
        name: 'Lens Done Property',
        desc: 'Frontmatter property read as the lens bar value.',
        control: {
          type: 'text',
          key: 'lensDoneProperty',
          placeholder: 'done',
          validate: (v: string) =>
            isLegendTerm(v)
              ? undefined
              : 'Enter a property name without spaces.',
        },
      },
      {
        name: 'Lens Total Property',
        desc: 'Frontmatter property read as the lens bar total (100% value).',
        control: {
          type: 'text',
          key: 'lensTotalProperty',
          placeholder: 'total',
          validate: (v: string) =>
            isLegendTerm(v)
              ? undefined
              : 'Enter a property name without spaces.',
        },
      },
    ];
  }

  // ------------------------------------------------------------------
  // Inline documentation
  // ------------------------------------------------------------------

  private renderDocumentation(): void {
    const { containerEl } = this;

    containerEl.createEl('h2', { text: 'Documentation' });
    containerEl.createEl('p', {
      text: 'This plugin renders interactive progress bars inside ```progress-bar``` code blocks. Available options:',
    });

    const optionLines = [
      'name: unique alphabetic identifier used to remember progress per note.',
      'initialProgress: starting value shown when nothing was saved today.',
      'total: value representing 100% for this bar.',
      'color: fill color of the bar.',
      'backgroundColor: track color behind the fill.',
      'increment: amount added on each left click.',
      'width: CSS width of the widget (e.g. "100%").',
      'height: CSS height of the track (e.g. "30px").',
      'legend: text below the bar; supports {current_progress}, {total} and {percent}.',
      'animation: one of "instant", "smooth", "wave".',
      'transitionDuration: CSS duration of the transition (e.g. "1s").',
      'legendFontSize: font size of the legend text (e.g. "1em").',
      'source: manual (default), time, tasks, or property — where the value comes from.',
      'timeRange: day, week, month, year, or custom with start/end dates (source: time).',
      'property: frontmatter key to read (source: property). taskFilter: substring filter (source: tasks).',
      'startDate/deadline: pace window (YYYY-MM-DD) enabling the marker and {pace}.',
      'graceDays: missed days tolerated inside {streak}. historyView: none, heatmap, or chart.',
      'colorDark/backgroundColorDark: dark-theme color overrides.',
    ];
    containerEl.createEl('ul', {}, (ul) => {
      for (const line of optionLines) {
        ul.createEl('li', { text: line });
      }
    });

    containerEl.createEl('h3', { text: 'Examples' });
    this.renderExample(containerEl, [
      'name: Progress',
      'initialProgress: 50',
      'total: 200',
      'color: #ff0000',
      'backgroundColor: #000000',
      'increment: 5',
      'width: 100%',
      'height: 30px',
      'legend: "Progress: {current_progress}/{total}"',
      'animation: wave',
      'transitionDuration: 1s',
      'legendFontSize: 1em',
    ]);
    this.renderExample(containerEl, [
      'name: Completed',
      'initialProgress: 70',
      'total: 150',
      'color: #00ff00',
      'width: 80%',
      'height: 20px',
      'legend: "Completed: {percent}%"',
      'animation: smooth',
    ]);
  }

  private renderExample(parentEl: HTMLElement, lines: string[]): void {
    parentEl.createEl('pre', {}, (pre) => {
      pre.createEl('code', {
        text: ['```progress-bar', ...lines, '```'].join('\n'),
      });
    });
  }
}
