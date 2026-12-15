/**
 * One-sentence log modal (SOTA wave-2 voice/text check-in pattern):
 * type "Water +250", "Water = 500", or "Water done" and the named
 * bar is updated through the same bounded record path as clicks.
 * The modal only parses intent; the plugin resolves the bar.
 */

import { Modal, type App } from 'obsidian';

export class SentenceLogModal extends Modal {
  constructor(
    app: App,
    private readonly onSubmit: (text: string) => void
  ) {
    super(app);
  }

  override onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: 'Log progress by sentence' });
    contentEl.createEl('p', {
      text: 'Examples: "Water +250", "Water = 500", "Water done".',
    });
    const input = contentEl.createEl('input', { type: 'text' });
    input.setAttribute('aria-label', 'Sentence, e.g. Water +250');
    input.placeholder = 'Water +250';
    const button = contentEl.createEl('button', {
      text: 'Log it',
      cls: 'mod-cta',
    });
    const submit = (): void => {
      const text = input.value.trim();
      if (text !== '') {
        this.onSubmit(text);
      }
      this.close();
    };
    // Modal has no registerDomEvent (does not extend Component).
    button.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        submit();
      }
    });
    input.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
