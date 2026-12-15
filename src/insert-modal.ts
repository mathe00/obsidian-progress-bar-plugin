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
    const refreshPreview = (): void => {
      preview.textContent = `Preview (legend): ${legendInput.value.replace('{current_progress}', '0').replace('{total}', totalInput.value || '100')}`;
    };
    // Modal does not extend Component (no registerDomEvent in the API),
    // so modal-internal listeners use addEventListener directly.
    for (const input of [totalInput, legendInput]) {
      input.addEventListener('input', refreshPreview);
    }
    refreshPreview();

    const insertButton = contentEl.createEl('button', {
      text: 'Insert bar',
      cls: 'mod-cta',
    });
    insertButton.addEventListener('click', () => {
      const block = buildBarBlock({
        name:
          nameInput.value.trim() === '' ? 'Progress' : nameInput.value.trim(),
        total: Number.parseInt(totalInput.value, 10) || this.settings.total,
        increment: Number.parseInt(incrementInput.value, 10) || 10,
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
