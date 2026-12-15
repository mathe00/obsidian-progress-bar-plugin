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
import { normalizePluginSettings } from './types';
import {
  buildBarBlock,
  parseBarGroup,
  streakWithGrace,
  todayISO,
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

  /** Write `Progress History Export.md` summarizing every recorded bar. */
  private async exportProgressHistory(): Promise<void> {
    try {
      const data = await this.memory.load();
      const today = todayISO();
      const lines = [
        '# Progress History Export',
        '',
        `Exported ${today} from Interactive Progress Bar Plugin.`,
        '',
        '| Bar | Today | Streak (days) | Last 7 days |',
        '|---|---|---|---|',
      ];
      for (const key of Object.keys(data).sort()) {
        const entry = data[key];
        if (entry === undefined) {
          continue;
        }
        const history = entry.history ?? {};
        const streak = streakWithGrace(history, today, this.settings.graceDays);
        const last7: string[] = [];
        for (let offset = 6; offset >= 0; offset--) {
          const d = new Date();
          d.setDate(d.getDate() - offset);
          last7.push(`${history[todayISO(d)] ?? '·'}`);
        }
        lines.push(
          `| ${key} | ${entry.date === today ? entry.progress : '·'} | ${streak} | ${last7.join(', ')} |`
        );
      }
      lines.push('');
      await this.app.vault.adapter.write(
        'Progress History Export.md',
        lines.join('\n')
      );
      new Notice(
        `Exported ${Object.keys(data).length} bars to Progress History Export.md`
      );
    } catch (error) {
      console.error('[progress-bar-plugin] History export failed:', error);
      new Notice('Progress history export failed — see console');
    }
  }
}
