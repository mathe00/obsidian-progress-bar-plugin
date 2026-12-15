/**
 * Tests for the guided insert form: fields are driven through their
 * rendered inputs, the preview updates live, and Insert hands the
 * exact fenced block to the editor (bounded write surface).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InsertBarModal } from './insert-modal';
import { createDefaultSettings } from './types';
import type { Editor } from 'obsidian';

function renderModal(): {
  editor: { replaceSelection: ReturnType<typeof vi.fn> };
  modal: InsertBarModal;
  field: (label: string) => HTMLInputElement;
  insertButton: () => HTMLElement;
} {
  const editor = { replaceSelection: vi.fn(), getValue: () => '' };
  const modal = new InsertBarModal(
    {} as never,
    editor as unknown as Editor,
    createDefaultSettings()
  );
  modal.open();
  const field = (label: string): HTMLInputElement => {
    const found = [...document.querySelectorAll('input')].find(
      (i) => i.getAttribute('aria-label') === label
    );
    if (found === undefined) {
      throw new Error(`field not found: ${label}`);
    }
    return found as HTMLInputElement;
  };
  const insertButton = (): HTMLElement => {
    const found = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Insert bar'
    );
    if (found === undefined) {
      throw new Error('insert button not found');
    }
    return found as HTMLElement;
  };
  return { editor, modal, field, insertButton };
}

describe('InsertBarModal', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('inserts the previewed block with the entered values', () => {
    const { editor, field, insertButton } = renderModal();

    const name = field('Bar name');
    name.value = 'FormBar';
    const total = field('Total (100% value)');
    total.value = '500';
    const legend = field('Legend text');
    legend.value = 'Done {current_progress}/{total}';
    legend.dispatchEvent(new Event('input', { bubbles: true }));

    expect(document.body.textContent).toContain('Done 0/500');

    insertButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(editor.replaceSelection).toHaveBeenCalledOnce();
    const block = String(editor.replaceSelection.mock.calls[0]?.[0] ?? '');
    expect(block).toContain('```progress-bar');
    expect(block).toContain('name: FormBar');
    expect(block).toContain('total: 500');
    expect(block).toContain('legend: Done {current_progress}/{total}');
  });

  it('falls back to the name Progress when the name field is empty', () => {
    const { editor, field, insertButton } = renderModal();
    field('Bar name').value = '';
    insertButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const block = String(editor.replaceSelection.mock.calls[0]?.[0] ?? '');
    expect(block).toContain('name: Progress');
  });

  it('falls back to settings defaults for negative total/increment', () => {
    const { editor, field, insertButton } = renderModal();
    field('Total (100% value)').value = '-5';
    field('Increment per click').value = '0';
    insertButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const block = String(editor.replaceSelection.mock.calls[0]?.[0] ?? '');
    expect(block).toContain('total: 100');
    expect(block).toContain('increment: 10');
  });

  it('closes after inserting', () => {
    const { modal, insertButton } = renderModal();
    insertButton().dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(document.body.contains(modal.contentEl)).toBe(false);
  });
});
