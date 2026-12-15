/**
 * Tests for the custom Bases view row rendering (pure DOM part).
 */

import { describe, expect, it } from 'vitest';
import {
  basesRowPercent,
  renderBasesGroups,
  renderBasesRows,
} from './bases-view';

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
    // Over-total done is clamped for ARIA (label still shows raw 15/10).
    expect(bars[1]?.getAttribute('aria-valuenow')).toBe('10');
    expect(container.textContent).toContain('Alpha · 3/10 (30%)');
    expect(container.textContent).toContain('Gamma · 0/0 (0%)');
    expect(basesRowPercent(5, 0)).toBe(0);
    expect(basesRowPercent(150, 100)).toBe(100);
  });

  it('renders grouped sections with headings', () => {
    const container = document.createElement('div');
    renderBasesGroups(container, [
      { title: 'Active', rows: [{ name: 'Alpha', done: 1, total: 2 }] },
      { title: 'Done', rows: [{ name: 'Beta', done: 5, total: 5 }] },
    ]);
    expect(container.textContent).toContain('Active');
    expect(container.textContent).toContain('Done');
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(2);
  });

  it('renders an empty state for zero rows', () => {
    const container = document.createElement('div');
    renderBasesRows(container, []);
    expect(container.textContent).toContain('No progress rows');
    expect(container.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
  });
});
