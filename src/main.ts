/**
 * Plugin entry point.
 *
 * Responsibilities are deliberately thin: load/validate settings, expose the
 * memory store, register the ```progress-bar``` code-block processor and the
 * settings tab. Rendering and persistence live in their own modules.
 */

import { Notice, Plugin, TFile } from 'obsidian';
import { ProgressBar, type ProgressBarHost } from './progress-bar';
import { ProgressMemoryStore } from './memory';
import { ProgressBarSettingTab } from './settings';
import { InsertBarModal } from './insert-modal';
import { SentenceLogModal } from './sentence-modal';
import { normalizePluginSettings } from './types';
import {
  buildBarBlock,
  parseBarGroup,
  parseSentenceLog,
  sanitizeBarName,
  streakWithGrace,
  todayISO,
  weekKeyOf,
} from './utils';

/**
 * Interactive Progress Bar plugin.
 *
 * Renders clickable progress bars from ```progress-bar``` code blocks.
 * Each bar persists its own daily progress in
 * `<plugin-folder>/progressBarMemory.json` through the vault adapter.
 */
export default class ProgressBarsPlugin
  extends Plugin
  implements ProgressBarHost
{
  /** Validated settings - always a complete object, never partial data. */
  override settings = normalizePluginSettings(undefined);

  /** Initialized during `onload`, once the vault adapter is available. */
  memory!: ProgressMemoryStore;

  /** Status-bar daily score element (created in onload). */
  private statusBarEl: HTMLElement | undefined = undefined;

  override async onload(): Promise<void> {
    this.settings = normalizePluginSettings(await this.loadData());

    // The adapter API works on desktop and mobile alike (the legacy build
    // used raw `fs`, which broke the `isDesktopOnly: false` promise).
    this.memory = new ProgressMemoryStore(
      this.app.vault.adapter,
      this.manifest.dir ?? ''
    );

    this.registerMarkdownCodeBlockProcessor(
      'progress-bar',
      (source, el, ctx) => {
        // The child component renders itself during its own onload() and
        // Obsidian tears it down automatically with the view.
        ctx.addChild(new ProgressBar(this, source, ctx.sourcePath, el));
      }
    );

    // Plural group blocks: one titled container, several bars, optional
    // sort by initial percent. Bars keep their individual persistence.
    this.registerMarkdownCodeBlockProcessor(
      'progress-bars',
      (source, el, ctx) => {
        const group = parseBarGroup(source, this.settings);
        const wrap = el.createDiv({ cls: 'progress-bar-group' });
        if (group.title !== '') {
          wrap.createEl('h4', { text: group.title });
        }
        for (const barOptions of group.bars) {
          const child = wrap.createDiv();
          ctx.addChild(
            new ProgressBar(this, '', ctx.sourcePath, child, barOptions)
          );
        }
      }
    );

    this.addSettingTab(new ProgressBarSettingTab(this.app, this));

    this.statusBarEl = this.addStatusBarItem();
    void this.updateStatusBar();

    // First-run scaffolding (UX audit ONB-STARTER-DATA): creating a bar
    // used to require hand-writing YAML copied from the README. This
    // command inserts a complete, named block at the cursor so the
    // first bar works (and persists) without leaving the note.
    this.addCommand({
      id: 'insert-progress-bar',
      name: 'Insert progress bar',
      editorCallback: (editor) => {
        const existing = editor.getValue();
        let name = 'Progress';
        let suffix = 1;
        while (existing.includes(`name: ${name}`)) {
          suffix += 1;
          name = `Progress${suffix}`;
        }
        editor.replaceSelection(
          buildBarBlock({
            name,
            total: this.settings.total,
            increment: 10,
            legend: 'Progress: {current_progress}/{total}',
            color: this.settings.barColor,
            animation: this.settings.animation,
          })
        );
      },
    });

    this.addCommand({
      id: 'insert-progress-bar-form',
      name: 'Insert progress bar (form)',
      editorCallback: (editor) => {
        new InsertBarModal(this.app, editor, this.settings).open();
      },
    });

    // Bounded agent/export surface: read-only Markdown export of the
    // recorded history. No command in this plugin deletes bars or
    // history entries; writes are insert/backfill of values only.
    this.addCommand({
      id: 'export-progress-history',
      name: 'Export progress history (Markdown)',
      callback: () => {
        void this.exportProgressHistory();
      },
    });

    this.addCommand({
      id: 'log-progress-by-sentence',
      name: 'Log progress by sentence',
      callback: () => {
        new SentenceLogModal(this.app, (text) => {
          void this.logSentence(text);
        }).open();
      },
    });

    // Daily reset: drop entries not stamped with today's date.
    await this.memory.pruneOldEntries();
  }

  /**
   * Persist current settings to `data.json`.
   * Called by the settings tab after every validated change.
   */
  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** Raw note content for `source: tasks` bars ('' when unreadable). */
  async readNoteContent(notePath: string): Promise<string> {
    try {
      return await this.app.vault.adapter.read(notePath);
    } catch {
      return '';
    }
  }

  /** Frontmatter value for `source: property` bars (undefined if absent). */
  async getPropertyValue(notePath: string, key: string): Promise<unknown> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) {
      return undefined;
    }
    const cache = this.app.metadataCache.getFileCache(file);
    return cache?.frontmatter?.[key];
  }

  /** Write a numeric frontmatter value (write-back target note). */
  async writePropertyValue(
    notePath: string,
    key: string,
    value: number
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) {
      return;
    }
    await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
      frontmatter[key] = value;
    });
  }

  /** Host callback: a bar persisted — refresh the status-bar score. */
  onProgressRecorded(): void {
    void this.updateStatusBar();
  }

  /** Status-bar daily score: mean completion across today's bars. */
  private async updateStatusBar(): Promise<void> {
    if (this.statusBarEl === undefined) {
      return;
    }
    try {
      const data = await this.memory.load();
      const today = todayISO();
      const weekKey = weekKeyOf(today);
      let sum = 0;
      let counted = 0;
      for (const entry of Object.values(data)) {
        const total = entry.total;
        if (total === undefined || total <= 0) {
          continue;
        }
        const key = entry.cadence === 'weekly' ? weekKey : today;
        const value = entry.history?.[key];
        if (value === undefined || value < 0) {
          continue;
        }
        sum += (value / total) * 100;
        counted += 1;
      }
      this.statusBarEl.setText(
        counted === 0
          ? 'Today —'
          : `Today ${counted} bar${counted === 1 ? '' : 's'} · ${Math.round(sum / counted)}%`
      );
    } catch {
      // Status bar is decoration: never break the plugin over it.
    }
  }

  /**
   * One-sentence logging ("Water +250", "Water done"): resolves the
   * bar by name suffix in the memory map and records through the
   * same bounded path as clicks. Ambiguous or unknown names are
   * refused with a Notice — nothing is guessed or deleted.
   */
  private async logSentence(text: string): Promise<void> {
    const parsed = parseSentenceLog(text);
    if (parsed === null) {
      new Notice('Could not parse — try "Water +250" or "Water done"');
      return;
    }
    const wanted = sanitizeBarName(parsed.name).toLowerCase();
    const data = await this.memory.load();
    const matches = Object.keys(data).filter((key) =>
      key.toLowerCase().endsWith(`-${wanted}`)
    );
    if (matches.length !== 1) {
      new Notice(
        matches.length === 0
          ? `No bar named "${parsed.name}" in progress memory yet`
          : `Ambiguous name "${parsed.name}" matches ${matches.length} bars — open one and log there`
      );
      return;
    }
    const key = matches[0] as string;
    const entry = data[key];
    const today = todayISO();
    const dateKey = entry?.cadence === 'weekly' ? weekKeyOf(today) : today;
    const current =
      entry?.history?.[dateKey] ??
      (entry?.date === dateKey ? entry.progress : 0);
    const total = entry?.total ?? this.settings.total;
    const next =
      parsed.kind === 'add'
        ? current + parsed.amount
        : parsed.kind === 'set'
          ? parsed.amount
          : total;
    const meta: {
      graceDays?: number;
      total?: number;
      cadence?: 'daily' | 'weekly';
    } = {
      total,
    };
    if (entry?.graceDays !== undefined) meta.graceDays = entry.graceDays;
    if (entry?.cadence !== undefined) meta.cadence = entry.cadence;
    await this.memory.recordProgress(key, dateKey, next, meta);
    new Notice(`Logged ${next} for ${parsed.name}`);
    void this.updateStatusBar();
  }

  /** Write Markdown + HTML history exports summarizing every bar. */
  private async exportProgressHistory(): Promise<void> {
    try {
      const data = await this.memory.load();
      const today = todayISO();
      interface Row {
        key: string;
        todayValue: number | string;
        streak: number;
        last7: string;
        activeDays: number;
        bestDay: number;
        bestStreak: number;
      }
      const rows: Row[] = [];
      for (const key of Object.keys(data).sort()) {
        const entry = data[key];
        if (entry === undefined) {
          continue;
        }
        const history = entry.history ?? {};
        // Per-bar grace snapshot wins over the global default so the
        // exported streak matches the legend streak (dialectic M7).
        const streak = streakWithGrace(
          history,
          today,
          entry.graceDays ?? this.settings.graceDays,
          entry.cadence === 'weekly' ? 7 : 1
        );
        const last7: string[] = [];
        for (let offset = 6; offset >= 0; offset--) {
          const d = new Date();
          d.setDate(d.getDate() - offset);
          last7.push(`${history[todayISO(d)] ?? '·'}`);
        }
        const todayValue =
          history[today] ?? (entry.date === today ? entry.progress : '·');
        // Year-review aggregates over the whole recorded history.
        let activeDays = 0;
        let bestDay = 0;
        let bestStreak = 0;
        let run = 0;
        let previousTime = Number.NaN;
        for (const day of Object.keys(history).sort()) {
          const value = history[day] ?? 0;
          if (value > 0) {
            activeDays += 1;
            if (value > bestDay) bestDay = value;
            const time = Date.parse(`${day}T00:00:00`);
            run =
              Number.isFinite(time) &&
              Number.isFinite(previousTime) &&
              time - previousTime === 24 * 60 * 60 * 1000
                ? run + 1
                : 1;
            if (run > bestStreak) bestStreak = run;
            previousTime = time;
          } else {
            run = 0;
            previousTime = Number.NaN;
          }
        }
        rows.push({
          key,
          todayValue,
          streak,
          last7: last7.join(', '),
          activeDays,
          bestDay,
          bestStreak,
        });
      }
      const perfectToday =
        rows.length > 0 &&
        rows.every((r) => {
          const entry = data[r.key];
          return (
            entry?.total !== undefined &&
            typeof r.todayValue === 'number' &&
            r.todayValue >= entry.total
          );
        });
      const lines = [
        '# Progress History Export',
        '',
        `Exported ${today} from Interactive Progress Bar Plugin.`,
        '',
        `Perfect day today: **${perfectToday ? 'yes' : 'no'}**`,
        '',
        '| Bar | Today | Streak (days) | Last 7 days |',
        '|---|---|---|---|',
        ...rows.map(
          (r) => `| ${r.key} | ${r.todayValue} | ${r.streak} | ${r.last7} |`
        ),
        '',
        '## Year summary',
        '',
        '| Bar | Active days | Best day | Best streak |',
        '|---|---|---|---|',
        ...rows.map(
          (r) =>
            `| ${r.key} | ${r.activeDays} | ${r.bestDay} | ${r.bestStreak} |`
        ),
        '',
      ];
      await this.app.vault.adapter.write(
        'Progress History Export.md',
        lines.join('\n')
      );
      const escapeHtml = (s: string): string =>
        s
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;');
      const htmlRows = rows
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.key)}</td><td>${escapeHtml(String(r.todayValue))}</td><td>${r.streak}</td><td>${escapeHtml(r.last7)}</td><td>${r.activeDays}</td><td>${r.bestDay}</td><td>${r.bestStreak}</td></tr>`
        )
        .join('\n');
      const html = [
        '<!DOCTYPE html>',
        `<html lang="en"><head><meta charset="utf-8"><title>Progress History Export</title>`,
        '<style>body{font-family:system-ui,sans-serif;margin:2rem}table{border-collapse:collapse}th,td{border:1px solid #888;padding:4px 10px;text-align:left}@media print{body{margin:0}}</style></head>',
        `<body><h1>Progress History Export</h1><p>Exported ${today}. Perfect day today: <strong>${perfectToday ? 'yes' : 'no'}</strong></p>`,
        '<table><thead><tr><th>Bar</th><th>Today</th><th>Streak</th><th>Last 7 days</th><th>Active days</th><th>Best day</th><th>Best streak</th></tr></thead>',
        `<tbody>${htmlRows}</tbody></table>`,
        '</body></html>',
      ].join('\n');
      await this.app.vault.adapter.write('Progress History Export.html', html);
      new Notice(
        `Exported ${rows.length} bars to Progress History Export.md/.html`
      );
    } catch (error) {
      console.error('[progress-bar-plugin] History export failed:', error);
      new Notice('Progress history export failed — see console');
    }
  }
}
