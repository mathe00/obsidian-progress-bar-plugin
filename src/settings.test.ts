/**
 * Tests for the settings tab: every control is driven through its real
 * rendered element (input/select/checkbox events), and assertions read
 * back the persisted plugin.settings — the same visible = persisted
 * contract the blur validation guarantees.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressBarSettingTab } from './settings';
import { createDefaultSettings } from './types';
import type ProgressBarsPlugin from './main';

interface FakePlugin {
  settings: ReturnType<typeof createDefaultSettings>;
  saveSettings: ReturnType<typeof vi.fn>;
}

function renderTab(): {
  plugin: FakePlugin;
  containerEl: HTMLElement;
  tab: ProgressBarSettingTab;
  item: (name: string) => HTMLElement;
  inputOf: (item: HTMLElement) => HTMLInputElement;
} {
  const plugin: FakePlugin = {
    settings: createDefaultSettings(),
    saveSettings: vi.fn(() => Promise.resolve()),
  };
  const tab = new ProgressBarSettingTab(
    {} as never,
    plugin as unknown as ProgressBarsPlugin
  );
  tab.display();
  const containerEl = tab.containerEl;
  document.body.appendChild(containerEl);
  const item = (name: string): HTMLElement => {
    const found = [...containerEl.querySelectorAll('.setting-item')].find(
      (el) => el.textContent?.includes(name)
    );
    if (found === undefined) {
      throw new Error(`setting item not found: ${name}`);
    }
    return found as HTMLElement;
  };
  const inputOf = (itemEl: HTMLElement): HTMLInputElement => {
    const input = itemEl.querySelector<HTMLInputElement>('input');
    if (input === null) {
      throw new Error('no input in setting item');
    }
    return input;
  };
  return { plugin, containerEl, tab, item, inputOf };
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function blur(input: HTMLInputElement): void {
  input.dispatchEvent(new Event('blur', { bubbles: true }));
}

describe('ProgressBarSettingTab', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('renders every setting row plus inline documentation', () => {
    const { containerEl } = renderTab();
    expect(containerEl.querySelectorAll('.setting-item')).toHaveLength(15);
    expect(containerEl.textContent).toContain('Documentation');
    expect(containerEl.textContent).toContain('name: Progress');
  });

  it('persists a valid color typed into the field', () => {
    const { plugin, item, inputOf } = renderTab();
    type(inputOf(item('Default Bar Color')), '#00ff00');
    expect(plugin.settings.barColor).toBe('#00ff00');
    expect(plugin.saveSettings).toHaveBeenCalled();
  });

  it('does not persist an invalid color and restores it on blur', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Default Bar Color'));
    type(input, 'notacolor');
    expect(plugin.settings.barColor).toBe('#4caf50');
    blur(input);
    expect(input.value).toBe('#4caf50');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(plugin.settings.barColor).toBe('#4caf50');
  });

  it('restores an invalid total on blur instead of diverging silently', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Total Value'));
    type(input, 'abc');
    expect(plugin.settings.total).toBe(100);
    blur(input);
    expect(input.value).toBe('100');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('never persists a partially numeric total like "10abc"', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Total Value'));
    type(input, '10abc');
    expect(plugin.settings.total).toBe(100);
    blur(input);
    expect(input.value).toBe('100');
    expect(plugin.settings.total).toBe(100);
  });

  it('restores a blanked legend term on blur', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Progress Term'));
    type(input, '');
    blur(input);
    expect(input.value).toBe('current_progress');
    expect(plugin.settings.progressTerm).toBe('current_progress');
  });

  it('validates grace days as a non-negative integer', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Grace Days'));
    type(input, '3');
    expect(plugin.settings.graceDays).toBe(3);
    type(input, 'abc');
    blur(input);
    expect(input.value).toBe('3');
    expect(plugin.settings.graceDays).toBe(3);
  });

  it('validates vacation ranges and restores invalid text on blur', () => {
    const { plugin, item, inputOf } = renderTab();
    const input = inputOf(item('Vacation Periods'));
    type(input, '2026-12-24:2027-01-02');
    expect(plugin.settings.vacationRanges).toBe('2026-12-24:2027-01-02');
    type(input, 'soon-ish');
    expect(plugin.settings.vacationRanges).toBe('2026-12-24:2027-01-02');
    blur(input);
    expect(input.value).toBe('2026-12-24:2027-01-02');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // Clearing the field is a valid state (no vacations), not an error.
    type(input, '');
    expect(plugin.settings.vacationRanges).toBe('');
    blur(input);
    expect(input.value).toBe('');
    // Reversed ranges are rejected and restored, never persisted.
    type(input, '2026-12-24:2027-01-02');
    expect(plugin.settings.vacationRanges).toBe('2026-12-24:2027-01-02');
    type(input, '2027-01-02:2026-12-24');
    expect(plugin.settings.vacationRanges).toBe('2026-12-24:2027-01-02');
    blur(input);
    expect(input.value).toBe('2026-12-24:2027-01-02');
  });

  it('exposes declarative definitions mirroring the classic tab (searchable)', () => {
    const { tab } = renderTab();
    const definitions = tab.getSettingDefinitions();
    expect(definitions).toHaveLength(15);
    const names = definitions.map((d) => (d as { name?: string }).name);
    expect(names).toContain('Vacation Periods');
    expect(names).toContain('Lens Folder');
    const colorDef = definitions.find(
      (d) => (d as { name?: string }).name === 'Default Bar Color'
    );
    const control =
      colorDef && 'control' in colorDef ? colorDef.control : undefined;
    const validate = (control as { validate?: (v: string) => string | void })
      ?.validate;
    expect(validate?.('#00ff00')).toBeUndefined();
    expect(validate?.('notacolor')).toBeTypeOf('string');
  });

  it('applies dropdown and toggle changes', () => {
    const { plugin, item } = renderTab();

    const animationSelect =
      item('Animation Type').querySelector<HTMLSelectElement>('select');
    if (animationSelect === null) throw new Error('no animation select');
    animationSelect.value = 'wave';
    animationSelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(plugin.settings.animation).toBe('wave');

    const historySelect =
      item('History View').querySelector<HTMLSelectElement>('select');
    if (historySelect === null) throw new Error('no history select');
    historySelect.value = 'chart';
    historySelect.dispatchEvent(new Event('change', { bubbles: true }));
    expect(plugin.settings.historyView).toBe('chart');

    const toggle = item(
      'Enable Reset on Right Click'
    ).querySelector<HTMLInputElement>('input');
    if (toggle === null) throw new Error('no toggle');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    expect(plugin.settings.enableResetOnRightClick).toBe(false);
  });
});
