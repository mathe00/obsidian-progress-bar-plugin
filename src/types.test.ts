/**
 * Unit tests for settings normalization: arbitrary persisted data must
 * always rebuild into a complete, valid PluginSettings object.
 */

import { describe, expect, it } from 'vitest';
import { createDefaultSettings, normalizePluginSettings } from './types';

describe('normalizePluginSettings', () => {
  it('falls back to defaults for non-object data', () => {
    const defaults = createDefaultSettings();
    expect(normalizePluginSettings(undefined)).toEqual(defaults);
    expect(normalizePluginSettings(null)).toEqual(defaults);
    expect(normalizePluginSettings([1, 2])).toEqual(defaults);
    expect(normalizePluginSettings('nope')).toEqual(defaults);
  });

  it('keeps valid values and rejects invalid enums', () => {
    const normalized = normalizePluginSettings({
      animation: 'wave',
      historyView: 'heatmap',
      progressTerm: 'done',
    });
    expect(normalized.animation).toBe('wave');
    expect(normalized.historyView).toBe('heatmap');
    expect(normalized.progressTerm).toBe('done');

    const invalid = normalizePluginSettings({
      animation: 'rainbow',
      historyView: 'sparkle',
    });
    expect(invalid.animation).toBe('smooth');
    expect(invalid.historyView).toBe('none');
  });

  it('keeps only positive finite totals', () => {
    expect(normalizePluginSettings({ total: 250 }).total).toBe(250);
    expect(normalizePluginSettings({ total: 0 }).total).toBe(100);
    expect(normalizePluginSettings({ total: -5 }).total).toBe(100);
    expect(normalizePluginSettings({ total: 'many' }).total).toBe(100);
    expect(normalizePluginSettings({ total: Number.NaN }).total).toBe(100);
  });

  it('keeps boolean reset toggle only when boolean', () => {
    expect(
      normalizePluginSettings({ enableResetOnRightClick: false })
    ).toMatchObject({
      enableResetOnRightClick: false,
    });
    expect(
      normalizePluginSettings({ enableResetOnRightClick: 'yes' })
    ).toMatchObject({
      enableResetOnRightClick: true,
    });
  });

  it('floors grace days and rejects invalid values', () => {
    expect(normalizePluginSettings({ graceDays: 3 }).graceDays).toBe(3);
    expect(normalizePluginSettings({ graceDays: 2.7 }).graceDays).toBe(2);
    expect(normalizePluginSettings({ graceDays: -1 }).graceDays).toBe(0);
    expect(normalizePluginSettings({ graceDays: 'two' }).graceDays).toBe(0);
  });

  it('falls back on blank strings', () => {
    const normalized = normalizePluginSettings({
      progressTerm: '   ',
      barColor: '',
      transitionDuration: 42,
    });
    expect(normalized.progressTerm).toBe('current_progress');
    expect(normalized.barColor).toBe('#4caf50');
    expect(normalized.transitionDuration).toBe('0.5s');
  });
});
