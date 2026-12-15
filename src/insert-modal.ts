/**
 * Guided insert form (SOTA creation UX): a small modal with a live
 * legend preview that inserts a complete, named ```progress-bar block
 * at the editor cursor — the form counterpart of the one-command
 * insert in main.ts. Bounded write surface: it only ever inserts the
 * block the user just previewed; it never edits or deletes anything.
 */

import { Modal, type App, type Editor } from 'obsidian';
import { buildBarBlock } from './utils';
import { type PluginSettings } from './types';

/** Count bars named `name` in note text (tolerant to `name:X` spacing). */
function countNamedBars(content: string, name: string): number {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = content.match(
    new RegExp(`name\\s*:\\s*${escaped}(?=\\s|$)`, 'gm')
  );
  return matches === null ? 0 : matches.length;
}

export class InsertBarModal extends Modal {
  constructor(
    app: App,
    private readonly editor: Editor,
    private readonly settings: PluginSettings
  ) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: 'Insert progress bar' });

    const nameInput = contentEl.createEl('input', {
      type: 'text',
      value: 'Progress',
    });
    nameInput.setAttribute('aria-label', 'Bar name');
    nameInput.placeholder = 'name';
    const idInput = contentEl.createEl('input', { type: 'text' });
    idInput.setAttribute('aria-label', 'Stable bar ID (optional)');
    idInput.placeholder = 'stable id (optional, survives renames)';

    const totalInput = contentEl.createEl('input', {
      type: 'number',
      value: String(this.settings.total),
    });
    totalInput.setAttribute('aria-label', 'Total (100% value)');

    const incrementInput = contentEl.createEl('input', {
      type: 'number',
      value: '10',
    });
    incrementInput.setAttribute('aria-label', 'Increment per click');

    const legendInput = contentEl.createEl('input', {
      type: 'text',
      value: 'Progress: {current_progress}/{total}',
    });
    legendInput.setAttribute('aria-label', 'Legend text');

    const preview = contentEl.createEl('p', {
      text: 'Preview: Progress: 0/100',
    });
    const matchLine = contentEl.createEl('p', {});
    const refreshPreview = (): void => {
      preview.textContent = `Preview (legend): ${legendInput.value
        .split('{current_progress}')
        .join('0')
        .split('{total}')
        .join(totalInput.value || '100')}`;
      const wanted = nameInput.value.trim();
      const matches =
        wanted === '' ? 0 : countNamedBars(this.editor.getValue(), wanted);
      matchLine.textContent =
        matches === 0
          ? 'No bar with this name in this note yet.'
          : `${matches} existing bar(s) named "${wanted}" in this note — inserting will de-duplicate with a numeric suffix.`;
    };
    // Modal does not extend Component (no registerDomEvent in the API),
    // so modal-internal listeners use addEventListener directly.
    for (const input of [nameInput, totalInput, legendInput]) {
      input.addEventListener('input', refreshPreview);
    }
    refreshPreview();

    const insertButton = contentEl.createEl('button', {
      text: 'Insert bar',
      cls: 'mod-cta',
    });
    insertButton.addEventListener('click', () => {
      // De-duplicate against the note being edited (same guarantee as
      // the one-command insert): never insert a second bar whose name
      // silently shares an existing bar's persistence key.
      const baseName =
        nameInput.value.trim() === '' ? 'Progress' : nameInput.value.trim();
      let name = baseName;
      let suffix = 1;
      const existing = this.editor.getValue();
      while (countNamedBars(existing, name) > 0) {
        suffix += 1;
        name = `${baseName}${suffix}`;
      }
      const parsedTotal = Number.parseInt(totalInput.value, 10);
      const parsedIncrement = Number.parseInt(incrementInput.value, 10);
      const block = buildBarBlock({
        name,
        id: idInput.value,
        total: parsedTotal > 0 ? parsedTotal : this.settings.total,
        increment: parsedIncrement > 0 ? parsedIncrement : 10,
        legend: legendInput.value,
        color: this.settings.barColor,
        animation: this.settings.animation,
      });
      this.editor.replaceSelection(block);
      this.close();
    });
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
