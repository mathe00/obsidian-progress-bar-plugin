/**
 * Plugin entry point.
 *
 * Responsibilities are deliberately thin: load/validate settings, expose the
 * memory store, register the ```progress-bar``` code-block processor and the
 * settings tab. Rendering and persistence live in their own modules.
 */

import {
  Notice,
  Plugin,
  TFile,
  type BasesViewRegistration,
  type CliData,
} from 'obsidian';
import { ProgressBar, type ProgressBarHost } from './progress-bar';
import { ProgressMemoryStore, memoryFilePath } from './memory';
import { ProgressBarSettingTab } from './settings';
import { InsertBarModal } from './insert-modal';
import { SentenceLogModal } from './sentence-modal';
import { ProgressBasesView } from './bases-view';
import { livePreviewExtension } from './live-preview';
import { normalizePluginSettings } from './types';
import {
  buildBarBlock,
  buildPdf,
  parseBarGroup,
  parseSentenceLog,
  parseVacationRanges,
  resolveBarOptions,
  sanitizeBarName,
  streakWithGrace,
  sumPropertyAcrossTag,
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

    // Folder lens (SOTA wave 6 Gizmo pattern): notes under the
    // configured folder get an auto-attached bar driven by their
    // frontmatter done/total properties, even without any code block.
    this.registerMarkdownPostProcessor((el, ctx) => {
      const folder = this.settings.lensFolder.trim().replace(/\/+$/, '');
      if (folder === '' || !ctx.sourcePath.startsWith(`${folder}/`)) {
        return;
      }
      const frontmatter = ctx.frontmatter as
        Record<string, unknown> | null | undefined;
      if (frontmatter === null || frontmatter === undefined) {
        return;
      }
      const doneRaw = frontmatter[this.settings.lensDoneProperty];
      const totalRaw = frontmatter[this.settings.lensTotalProperty];
      const done =
        typeof doneRaw === 'number'
          ? doneRaw
          : Number.parseFloat(String(doneRaw ?? ''));
      const total =
        typeof totalRaw === 'number'
          ? totalRaw
          : Number.parseFloat(String(totalRaw ?? ''));
      if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) {
        return;
      }
      const baseName =
        sanitizeBarName(
          ctx.sourcePath.split('/').pop()?.replace(/\.md$/, '') ?? ''
        ) || 'Note';
      // Derived property bar: follows frontmatter edits live via
      // metadata refresh instead of freezing a same-day snapshot (R6 D5).
      const source = [
        `name: ${baseName}`,
        'source: property',
        `property: ${this.settings.lensDoneProperty}`,
        `total: ${Math.round(total)}`,
        'legend: {current_progress}/{total}',
      ].join('\n');
      const wrap = el.ownerDocument.createElement('div');
      el.insertBefore(wrap, el.firstChild);
      ctx.addChild(new ProgressBar(this, source, ctx.sourcePath, wrap));
    });

    // Live Preview: fences render as real bars while editing too.
    this.registerEditorExtension(livePreviewExtension(this));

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
      id: 'restore-progress-backup',
      name: 'Restore progress memory backup',
      callback: () => {
        void this.restoreMemoryBackup();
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

    // URI deep-link surface (SOTA wave 5): obsidian://progress-bar?bar=Water&amount=250
    // from Shortcuts/Tasker/webhooks — routed through the same bounded
    // sentence path as in-app logging (exact resolution, clamp, queue).
    this.registerObsidianProtocolHandler('progress-bar', (params) => {
      const name = String(params['bar'] ?? params['name'] ?? '');
      if (name === '') {
        return;
      }
      const sentence =
        params['done'] !== undefined && params['done'] !== 'false'
          ? `${name} done`
          : params['value'] !== undefined
            ? `${name} = ${String(params['value'])}`
            : `${name} +${String(params['amount'] ?? '0')}`;
      void this.tryLogSentence(sentence);
    });

    // Optional platform surfaces, feature-detected for older Obsidian:
    // a custom Bases view (returns false when Bases is disabled) and
    // CLI handlers (1.12.2+) routed through the same bounded paths.
    const optionalHost = this as unknown as {
      registerBasesView?: (
        viewId: string,
        registration: BasesViewRegistration
      ) => boolean;
      registerCliHandler?: (
        command: string,
        description: string,
        flags: Record<
          string,
          { value?: string; description: string; required?: boolean }
        > | null,
        handler: (params: CliData) => string | Promise<string>
      ) => void;
    };
    if (typeof optionalHost.registerBasesView === 'function') {
      optionalHost.registerBasesView.call(
        this,
        'interactive-progress-bar:bars',
        {
          name: 'Progress Bars',
          icon: 'gauge',
          factory: (controller, containerEl) =>
            new ProgressBasesView(controller, containerEl),
          options: () => [
            {
              type: 'property',
              key: 'doneProperty',
              displayName: 'Done property',
            },
            {
              type: 'property',
              key: 'totalProperty',
              displayName: 'Total property (100 if unset)',
            },
          ],
        }
      );
    }
    if (typeof optionalHost.registerCliHandler === 'function') {
      try {
        optionalHost.registerCliHandler.call(
          this,
          'interactive-progress-bar-plugin:log',
          'Log progress to a named bar (same bounded path as the sentence command)',
          {
            name: {
              value: '<bar name>',
              description: 'Bar name',
              required: true,
            },
            amount: { value: '<amount>', description: 'Amount to add' },
            value: { value: '<value>', description: 'Exact value to set' },
            done: { description: 'Complete the bar' },
          },
          async (params) => {
            const name = String(params['name'] ?? '');
            const sentence =
              params['done'] !== undefined && params['done'] !== 'false'
                ? `${name} done`
                : params['value'] !== undefined
                  ? `${name} = ${String(params['value'])}`
                  : `${name} +${String(params['amount'] ?? '0')}`;
            const message = await this.tryLogSentence(sentence);
            return message.startsWith('Logged') ? message : `ERROR: ${message}`;
          }
        );
      } catch (error) {
        console.error(
          '[progress-bar-plugin] CLI handler registration failed:',
          error
        );
      }
    }

    // Live refresh (SOTA wave 3): derived bars follow their source
    // notes, and colors follow theme changes — no stale projections.
    this.registerEvent(
      this.app.metadataCache.on('changed', (file) => {
        ProgressBar.refreshDerivedFor(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on('rename', () => {
        ProgressBar.refreshAllDerived();
      })
    );
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        ProgressBar.refreshAllColors();
      })
    );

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

  /**
   * Sum a numeric property across notes carrying a tag (`source:
   * rollup`). The vault walk lives here; matching/summing is the pure
   * utils helper. Without this method every rollup bar silently read
   * 0 and recorded it as today's truth (dialectic R7 A1).
   */
  async sumPropertyAcrossTag(tag: string, property: string): Promise<number> {
    const candidates = this.app.vault.getMarkdownFiles().map((file) => {
      const cache = this.app.metadataCache.getFileCache(file);
      const tags: string[] = (cache?.tags ?? []).map((t) => t.tag);
      const fmTags =
        cache?.frontmatter?.['tags'] ?? cache?.frontmatter?.['tag'];
      if (typeof fmTags === 'string') {
        tags.push(fmTags);
      } else if (Array.isArray(fmTags)) {
        for (const t of fmTags as unknown[]) {
          if (typeof t === 'string') {
            tags.push(t);
          }
        }
      }
      return { tags, values: cache?.frontmatter ?? {} };
    });
    return sumPropertyAcrossTag(candidates, tag, property);
  }

  /** Write a numeric frontmatter value (write-back target note). */
  async writePropertyValue(
    notePath: string,
    key: string,
    value: number
  ): Promise<void> {
    let file = this.app.vault.getAbstractFileByPath(notePath);
    if (!(file instanceof TFile)) {
      // Target note does not exist yet: create it through the
      // template-aware API when available (1.16+), else give up quietly.
      try {
        const fm = this.app.fileManager as unknown as {
          createNewNote?: (options: unknown) => Promise<unknown>;
        };
        if (typeof fm.createNewNote === 'function') {
          const slash = notePath.lastIndexOf('/');
          const created = await fm.createNewNote({
            name: slash >= 0 ? notePath.slice(slash + 1) : notePath,
            parent: slash >= 0 ? notePath.slice(0, slash) : undefined,
          });
          file = created instanceof TFile ? created : null;
        }
      } catch (error) {
        console.error(
          '[progress-bar-plugin] Could not create write-back target note:',
          error
        );
        return;
      }
    }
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
        const value =
          entry.history?.[key] ??
          (entry.date === key ? entry.progress : undefined);
        if (value === undefined || value < 0) {
          continue;
        }
        sum += ((entry.invert ? total - value : value) / total) * 100;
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
  /** Modal wrapper: show the tryLogSentence result as a Notice. */
  private async logSentence(text: string): Promise<void> {
    new Notice(await this.tryLogSentence(text));
  }

  /**
   * Resolve + record one sentence log; returns the human message
   * (also the CLI contract — success text only on actual write).
   */
  private async tryLogSentence(text: string): Promise<string> {
    const parsed = parseSentenceLog(text);
    if (parsed === null) {
      return 'Could not parse — try "Water +250" or "Water done"';
    }
    const wanted = sanitizeBarName(parsed.name).toLowerCase();
    const data = await this.memory.load();
    // Exact bar-name resolution (dialectic R3 A2): stored name snapshot
    // first, else the legacy key parsed at the ".md-" boundary —
    // never suffix guessing ("Water" must not land on "Morning-Water").
    const legacyBarName = (key: string): string => {
      const idx = key.lastIndexOf('.md-');
      return idx >= 0 ? key.slice(idx + 4) : key;
    };
    const matches = Object.keys(data).filter((key) => {
      const barName = data[key]?.name ?? legacyBarName(key);
      const byId =
        data[key]?.id !== undefined &&
        sanitizeBarName(data[key].id as string).toLowerCase() === wanted;
      return byId || sanitizeBarName(barName).toLowerCase() === wanted;
    });
    // Resolve candidates from BOTH memory and vault blocks, merged by
    // exact key (dialectic R4 G6): a block edited after its snapshot
    // was taken wins for static options (total/cadence/invert/...),
    // while the in-queue compute below still reads the live value.
    // A name in memory AND as an unclicked block elsewhere = two bars.
    interface VaultHit {
      path: string;
      barName: string;
      id: string;
      total: number;
      cadence: 'daily' | 'weekly';
      invert: boolean;
      sourceMode: string;
      graceDays: number;
      initial: number;
    }
    const vaultHits: VaultHit[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      let content = '';
      try {
        content = await this.app.vault.adapter.read(file.path);
      } catch {
        continue;
      }
      // Singular + plural group fences, CRLF and trailing-space tolerant.
      for (const fence of content.matchAll(
        /```(progress-bars?)[^\S\r\n]*\r?\n([\s\S]*?)```/g
      )) {
        const body = fence[2] ?? '';
        const resolvedList =
          fence[1] === 'progress-bars'
            ? parseBarGroup(body, this.settings).bars
            : [resolveBarOptions(body, this.settings)];
        for (const resolved of resolvedList) {
          if (
            sanitizeBarName(resolved.name).toLowerCase() === wanted ||
            (resolved.id !== '' &&
              sanitizeBarName(resolved.id).toLowerCase() === wanted)
          ) {
            vaultHits.push({
              path: file.path,
              barName: resolved.name,
              id: resolved.id,
              total: resolved.total,
              cadence: resolved.cadence,
              invert: resolved.invert,
              sourceMode: resolved.sourceMode,
              graceDays: resolved.graceDays,
              initial: resolved.initialProgress,
            });
          }
        }
      }
    }
    const hitKey = (h: VaultHit): string =>
      h.id !== '' ? `${h.path}-id:${h.id}` : `${h.path}-${h.barName}`;
    const candidateKeys = new Set<string>([
      ...matches,
      ...vaultHits.map(hitKey),
    ]);
    if (candidateKeys.size !== 1) {
      return candidateKeys.size === 0
        ? `No bar named "${parsed.name}" in this vault`
        : `Ambiguous name "${parsed.name}" matches ${candidateKeys.size} bars — open one and log there`;
    }
    const key = [...candidateKeys][0] as string;
    const hit = vaultHits.find((h) => hitKey(h) === key);
    const entry =
      matches.length === 1 && matches[0] === key ? data[key] : undefined;
    const vaultTotal = hit?.total;
    const vaultInitial = hit?.initial ?? 0;
    const effectiveSourceMode = hit?.sourceMode ?? entry?.sourceMode;
    if (effectiveSourceMode !== undefined && effectiveSourceMode !== 'manual') {
      return `"${parsed.name}" is a derived (read-only) bar — log against its source instead`;
    }
    const today = todayISO();
    // Cadence for keying comes from the freshest source: the vault
    // block when found (a never-recorded weekly bar has no entry
    // snapshot yet), else the memory snapshot (dialectic R5 S2).
    const effectiveCadence = hit?.cadence ?? entry?.cadence ?? 'daily';
    const dateKey = effectiveCadence === 'weekly' ? weekKeyOf(today) : today;
    // Compute inside the store queue from the freshest entry: a click
    // landing during the vault scan above must not be overwritten by
    // a sum computed from a stale snapshot (dialectic R3 S4).
    let recordedValue = 0;
    try {
      const result = await this.memory.computeAndRecord(
        key,
        dateKey,
        (fresh) => {
          if (
            fresh?.sourceMode !== undefined &&
            fresh.sourceMode !== 'manual'
          ) {
            return null; // derived (read-only) — refused below
          }
          const freshHistory = fresh?.history?.[dateKey];
          const current =
            freshHistory !== undefined && freshHistory >= 0
              ? freshHistory
              : fresh?.date === dateKey
                ? fresh.progress
                : vaultInitial;
          // Fresh block options (vault scan) win over the memory
          // snapshot for static fields (G6: edited total/invert).
          const total = vaultTotal ?? fresh?.total ?? this.settings.total;
          const invert = hit?.invert ?? fresh?.invert ?? entry?.invert ?? false;
          return parsed.kind === 'add'
            ? current + (invert ? -parsed.amount : parsed.amount)
            : parsed.kind === 'set'
              ? parsed.amount
              : invert
                ? 0
                : total;
        },
        {
          graceDays:
            hit?.graceDays ?? entry?.graceDays ?? this.settings.graceDays,
          total: vaultTotal ?? entry?.total ?? this.settings.total,
          cadence: hit?.cadence ?? entry?.cadence ?? 'daily',
          invert: hit?.invert ?? entry?.invert ?? false,
          sourceMode: 'manual',
          name: hit?.barName ?? entry?.name ?? legacyBarName(key),
          initial: hit?.initial ?? entry?.initial ?? vaultInitial,
          id: hit?.id !== '' && hit?.id !== undefined ? hit.id : entry?.id,
        }
      );
      if (result.status === 'refused') {
        return `"${parsed.name}" is a derived (read-only) bar — log against its source instead`;
      }
      recordedValue = result.value;
    } catch (error) {
      console.error('[progress-bar-plugin] Sentence log failed:', error);
      return 'Could not save — progress was not logged (see console)';
    }
    void this.updateStatusBar();
    return `Logged ${recordedValue} for ${parsed.name}`;
  }

  /**
   * Restore the most recent automatic backup over the memory file.
   * Explicit user action behind a Notice button; backups rotate on
   * every verified save (see ProgressMemoryStore.save).
   */
  private async restoreMemoryBackup(): Promise<void> {
    const dir = this.manifest.dir ?? '';
    const backupPath =
      dir === ''
        ? 'progressBarMemory.backup-1.json'
        : `${dir}/progressBarMemory.backup-1.json`;
    let backupContent: string;
    try {
      if (!(await this.app.vault.adapter.exists(backupPath))) {
        new Notice('No progress memory backup found yet');
        return;
      }
      backupContent = await this.app.vault.adapter.read(backupPath);
    } catch (error) {
      console.error('[progress-bar-plugin] Backup read failed:', error);
      new Notice('Could not read the backup file (see console)');
      return;
    }
    const notice = new Notice(
      'Restore progressBarMemory.backup-1.json over current progress memory?',
      0
    );
    const restoreButton = document.createElement('button');
    restoreButton.textContent = 'Restore backup';
    restoreButton.addEventListener('click', () => {
      void (async () => {
        try {
          await this.app.vault.adapter.write(
            memoryFilePath(dir),
            backupContent
          );
          new Notice('Progress memory restored from backup-1');
          void this.updateStatusBar();
        } catch (error) {
          console.error('[progress-bar-plugin] Backup restore failed:', error);
          new Notice('Backup restore failed (see console)');
        }
        notice.hide();
      })();
    });
    notice.noticeEl.appendChild(restoreButton);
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
          entry.cadence === 'weekly' ? weekKeyOf(today) : today,
          entry.graceDays ?? this.settings.graceDays,
          entry.cadence === 'weekly' ? 7 : 1,
          entry.invert ?? false,
          entry.total,
          parseVacationRanges(this.settings.vacationRanges),
          { from: entry.lifeFrom ?? '', to: entry.lifeTo ?? '' },
          entry.definitions
        );
        const last7: string[] = [];
        const stepDays = entry.cadence === 'weekly' ? 7 : 1;
        const anchor = new Date();
        if (stepDays === 7) {
          anchor.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
        }
        for (let offset = 6; offset >= 0; offset--) {
          const d = new Date(anchor);
          d.setDate(d.getDate() - offset * stepDays);
          last7.push(`${history[todayISO(d)] ?? '·'}`);
        }
        const todayKey = entry.cadence === 'weekly' ? weekKeyOf(today) : today;
        const todayValue =
          history[todayKey] ?? (entry.date === todayKey ? entry.progress : '·');
        // Year-review aggregates over the whole recorded history.
        let activeDays = 0;
        let bestDay = 0;
        let bestStreak = 0;
        let run = 0;
        let previousTime = Number.NaN;
        const vacationRanges = parseVacationRanges(
          this.settings.vacationRanges
        );
        for (const day of Object.keys(history).sort()) {
          const value = history[day] ?? 0;
          // Paused/vacation days neither break nor extend the run —
          // matching the streak column's neutrality (dialectic G5).
          const neutral =
            value === -1 ||
            vacationRanges.some((r) => day >= r.start && day <= r.end);
          if (neutral) {
            previousTime = Date.parse(`${day}T00:00:00`);
            continue;
          }
          // Inverted goals: a day counts when budget was consumed
          // (value < total) and "best" means most consumed (G4).
          const active = entry.invert
            ? value >= 0 &&
              (entry.total !== undefined ? value < entry.total : value === 0)
            : value > 0;
          if (active) {
            activeDays += 1;
            const consumed = entry.invert ? (entry.total ?? 0) - value : value;
            if (consumed > bestDay) bestDay = consumed;
            const time = Date.parse(`${day}T00:00:00`);
            const stepMs =
              (entry.cadence === 'weekly' ? 7 : 1) * 24 * 60 * 60 * 1000;
            run =
              Number.isFinite(time) &&
              Number.isFinite(previousTime) &&
              Math.abs(time - previousTime - stepMs) < 2 * 60 * 60 * 1000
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
      // Perfect-day export semantics (dialectic R5 D5): the minimum
      // set when any bar declares minimum, else every recorded bar —
      // mirroring the legend's {perfect} rule at vault scope.
      const withTotals = Object.values(data).filter(
        (e) => e.total !== undefined
      );
      // Out-of-window life ranges are excluded both ways: ended bars
      // must not gate forever (R6), and not-yet-started bars must not
      // gate today either (dialectic R7 A7).
      const liveEntries = withTotals.filter(
        (e) =>
          !(e.lifeTo !== undefined && e.lifeTo < today) &&
          !(e.lifeFrom !== undefined && e.lifeFrom > today)
      );
      const minimumEntries = liveEntries.filter((e) => e.minimum);
      const relevant = minimumEntries.length > 0 ? minimumEntries : liveEntries;
      const perfectToday =
        relevant.length > 0 &&
        relevant.every((entry) => {
          const tk = entry.cadence === 'weekly' ? weekKeyOf(today) : today;
          const v =
            entry.history?.[tk] ??
            (entry.date === tk ? entry.progress : undefined);
          if (v === undefined || v < 0 || entry.total === undefined) {
            return false;
          }
          // Inverted goals complete at 0, not at total (dialectic G4).
          return entry.invert ? v <= 0 : v >= entry.total;
        });
      const lines = [
        '# Progress History Export',
        '',
        `Exported ${today} from Interactive Progress Bar Plugin.`,
        '',
        `All bars complete today (minimum set when any minimum bars exist): **${perfectToday ? 'yes' : 'no'}**`,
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
        `<body><h1>Progress History Export</h1><p>Exported ${today}. All bars complete today (minimum set when any minimum bars exist): <strong>${perfectToday ? 'yes' : 'no'}</strong></p>`,
        '<table><thead><tr><th>Bar</th><th>Today</th><th>Streak</th><th>Last 7 days</th><th>Active days</th><th>Best day</th><th>Best streak</th></tr></thead>',
        `<tbody>${htmlRows}</tbody></table>`,
        '</body></html>',
      ].join('\n');
      await this.app.vault.adapter.write('Progress History Export.html', html);
      const pdfLines = [
        'Progress History Export',
        `Exported ${today} - All bars complete today: ${perfectToday ? 'yes' : 'no'}`,
        '',
        ...rows.map(
          (r) =>
            `${r.key} | today ${r.todayValue} | streak ${r.streak} | last7 ${r.last7}`
        ),
        '',
        'Year summary (active days / best day / best streak):',
        ...rows.map(
          (r) => `${r.key} | ${r.activeDays} | ${r.bestDay} | ${r.bestStreak}`
        ),
      ];
      // ASCII-only PDF payload: safe through the text vault adapter.
      await this.app.vault.adapter.write(
        'Progress History Export.pdf',
        buildPdf(pdfLines)
      );
      // Machine-readable snapshot for home-screen widgets/scripts:
      // rewritten on every export with the generation date attached
      // so consumers can label stale files instead of trusting them.
      await this.app.vault.adapter.write(
        'progress-widget.json',
        JSON.stringify(
          {
            generatedAt: today,
            perfectToday,
            bars: rows.map((r) => ({
              bar: r.key,
              today: typeof r.todayValue === 'number' ? r.todayValue : null,
              streak: r.streak,
            })),
          },
          null,
          2
        )
      );
      new Notice(
        `Exported ${rows.length} bars to Progress History Export.md/.html`
      );
    } catch (error) {
      console.error('[progress-bar-plugin] History export failed:', error);
      new Notice('Progress history export failed — see console');
    }
  }
}
