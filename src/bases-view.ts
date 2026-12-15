/**
 * Custom Obsidian Bases view: one progress bar per row, driven by two
 * numeric properties (done/total). Registered only when the Bases core
 * plugin API exists in the running app (`registerBasesView` returns
 * false when Bases is disabled — honoured, never throws).
 *
 * Contract notes (Obsidian 1.10+): `this.data` is replaced on every
 * update and entries recreated, so rows are re-read per update;
 * bursts are coalesced with a 500 ms trailing debounce and an
 * entry-signature echo suppression.
 */

import { BasesView, type BasesEntry, type QueryController } from 'obsidian';
import { percentOf } from './utils';

export interface BasesBarRow {
  name: string;
  done: number;
  total: number;
}

/** Completion percent for one row (total<=0 renders empty, never NaN). */
export function basesRowPercent(done: number, total: number): number {
  return percentOf(done, total);
}

/** Render rows into a container (pure DOM, unit-testable with fakes). */
export function renderBasesRows(
  containerEl: HTMLElement,
  rows: readonly BasesBarRow[]
): void {
  containerEl.replaceChildren();
  if (rows.length === 0) {
    const empty = containerEl.ownerDocument.createElement('div');
    empty.textContent =
      'No progress rows — check the done/total property options.';
    containerEl.appendChild(empty);
    return;
  }
  for (const row of rows) {
    const line = containerEl.ownerDocument.createElement('div');
    const pct = basesRowPercent(row.done, row.total);
    const label = containerEl.ownerDocument.createElement('div');
    label.textContent = `${row.name} · ${row.done}/${row.total} (${Math.round(pct)}%)`;
    const track = containerEl.ownerDocument.createElement('div');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', `${row.total}`);
    // aria-valuenow must stay within [min,max] even for over-total data.
    track.setAttribute(
      'aria-valuenow',
      `${Math.min(Math.max(Math.round(row.done), 0), Math.max(row.total, 0))}`
    );
    track.setAttribute('aria-label', label.textContent);
    track.style.height = '10px';
    track.style.borderRadius = '5px';
    track.style.backgroundColor = 'var(--background-modifier-border, #ddd)';
    track.style.overflow = 'hidden';
    const fill = containerEl.ownerDocument.createElement('div');
    fill.style.height = '100%';
    fill.style.width = `${pct}%`;
    fill.style.backgroundColor = 'var(--interactive-accent, #4c6ef5)';
    track.appendChild(fill);
    line.append(label, track);
    containerEl.appendChild(line);
  }
}

/** Render grouped sections (Bases groupBy): heading + rows per group. */
export function renderBasesGroups(
  containerEl: HTMLElement,
  groups: readonly { title: string; rows: readonly BasesBarRow[] }[]
): void {
  containerEl.replaceChildren();
  for (const group of groups) {
    const section = containerEl.ownerDocument.createElement('div');
    const heading = containerEl.ownerDocument.createElement('div');
    heading.textContent = group.title;
    heading.style.fontWeight = '600';
    section.appendChild(heading);
    const body = containerEl.ownerDocument.createElement('div');
    renderBasesRows(body, group.rows);
    section.appendChild(body);
    containerEl.appendChild(section);
  }
}

function numericValue(entry: BasesEntry, propertyId: string | null): number {
  if (propertyId === null) {
    return Number.NaN;
  }
  const value = entry.getValue(propertyId as never);
  if (value === null) {
    return Number.NaN;
  }
  return Number.parseFloat(value.toString());
}

export class ProgressBasesView extends BasesView {
  type = 'interactive-progress-bar:bars';
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSignature = '';

  constructor(
    controller: QueryController,
    private readonly containerEl: HTMLElement
  ) {
    super(controller);
  }

  override onunload(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  override onDataUpdated(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.renderNow();
    }, 500);
  }

  private renderNow(): void {
    const doneId = this.config.getAsPropertyId('doneProperty');
    const totalId = this.config.getAsPropertyId('totalProperty');
    if (doneId === null) {
      // Unconfigured: prompt instead of confidently rendering 0/100 rows.
      this.lastSignature = 'unconfigured';
      renderBasesRows(this.containerEl, []);
      return;
    }
    const toRow = (entry: BasesEntry): BasesBarRow => {
      const doneRaw = numericValue(entry, doneId);
      const totalRaw = numericValue(entry, totalId);
      return {
        name: entry.file.basename,
        done: Number.isFinite(doneRaw) ? doneRaw : 0,
        // total=0 stays 0 (renders 0%, never NaN) — only non-numeric
        // totals fall back to the 100 default (dialectic R5 G7).
        total: Number.isFinite(totalRaw) ? Math.max(totalRaw, 0) : 100,
      };
    };
    const groups = this.data.groupedData;
    const groupHasKey = (g: (typeof groups)[number]): boolean => {
      const withHasKey = g as unknown as { hasKey?: () => boolean };
      if (typeof withHasKey.hasKey === 'function') {
        return withHasKey.hasKey();
      }
      return g.key !== null && g.key !== undefined && g.key.toString() !== '';
    };
    const hasGroups = groups.some(groupHasKey);
    const signature = JSON.stringify(
      hasGroups
        ? groups.map((g) => ({
            title: g.key?.toString() ?? '',
            rows: g.entries.map(toRow),
          }))
        : this.data.data.map(toRow)
    );
    if (signature === this.lastSignature) {
      return; // echo suppression: identical data, no repaint storm
    }
    this.lastSignature = signature;
    if (hasGroups) {
      renderBasesGroups(
        this.containerEl,
        groups.map((g) => ({
          title: g.key?.toString() ?? 'Ungrouped',
          rows: g.entries.map(toRow),
        }))
      );
      return;
    }
    renderBasesRows(this.containerEl, this.data.data.map(toRow));
  }
}
