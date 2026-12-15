/**
 * Tests for the custom Bases view row rendering (pure DOM part).
 */

import { describe, expect, it } from 'vitest';
import { basesRowPercent, renderBasesRows } from './bases-view';

describe('renderBasesRows', () => {
  it('renders one labelled bar per row with clamped percent', () => {
    const container = document.createElement('div');
    renderBasesRows(container, [
      { name: 'Alpha', done: 3, total: 10 },
      { name: 'Beta', done: 15, total: 10 },
      { name: 'Gamma', done: 0, total: 0 },
    ]);
    const bars = container.querySelectorAll('[role="progressbar"]');
    expect(bars).toHaveLength(3);
    expect(bars[0]?.getAttribute('aria-valuenow')).toBe('3');
    expect(bars[1]?.getAttribute('aria-valuenow')).toBe('15');
    expect(container.textContent).toContain('Alpha · 3/10 (30%)');
    expect(container.textContent).toContain('Gamma · 0/0 (0%)');
    expect(basesRowPercent(5, 0)).toBe(0);
    expect(basesRowPercent(150, 100)).toBe(100);
  });

  it('renders an empty state for zero rows', () => {
    const container = document.createElement('div');
    renderBasesRows(container, []);
    expect(container.textContent).toContain('No progress rows');
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
  });
});
