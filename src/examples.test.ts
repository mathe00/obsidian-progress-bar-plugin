/**
 * Shipped-examples gate (outsider P1): every ```progress-bar block in
 * examples/ must resolve with zero warnings, group blocks must parse,
 * and the Bases/DataviewJS examples must stay structurally intact.
 * A broken example fails `bun run check` like broken code.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultSettings } from './types';
import { parseBarGroup, resolveBarOptions } from './utils';

const examplesDir = join(process.cwd(), 'examples');

function readExample(relative: string): string {
  return readFileSync(join(examplesDir, relative), 'utf8');
}

function fences(content: string, lang: string): string[] {
  const bodies: string[] = [];
  const pattern = new RegExp(
    '```' + lang + '[^\\S\\r\\n]*\\r?\\n([\\s\\S]*?)```',
    'g'
  );
  for (const match of content.matchAll(pattern)) {
    bodies.push(match[1] ?? '');
  }
  return bodies;
}

describe('shipped examples (examples/)', () => {
  it('ships the expected example set', () => {
    const names = readdirSync(examplesDir, { recursive: true })
      .map((n) => String(n).replace(/\\/g, '/'))
      .sort();
    expect(names).toContain('daily-note.md');
    expect(names).toContain('dashboard.md');
    expect(names).toContain('Progress.base');
    expect(names).toContain('projects/Alpha.md');
    expect(names).toContain('projects/Beta.md');
    expect(names).toContain('dataviewjs-progress.md');
  });

  it('resolves every singular example block with zero warnings', () => {
    const settings = createDefaultSettings();
    for (const file of ['daily-note.md', 'dashboard.md']) {
      const blocks = fences(readExample(file), 'progress-bar');
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) {
        const resolved = resolveBarOptions(block, settings);
        expect(resolved.warnings).toEqual([]);
      }
    }
  });

  it('parses the dashboard group block into warning-free bars', () => {
    const settings = createDefaultSettings();
    const groups = fences(readExample('dashboard.md'), 'progress-bars');
    expect(groups).toHaveLength(1);
    const group = parseBarGroup(groups[0] ?? '', settings);
    expect(group.title).toBe('Sprint 12');
    expect(group.bars.length).toBeGreaterThanOrEqual(2);
    for (const bar of group.bars) {
      expect(bar.warnings).toEqual([]);
    }
  });

  it('keeps the Bases example wired to the registered view type', () => {
    const base = readExample('Progress.base');
    expect(base).toContain('type: interactive-progress-bar:bars');
    expect(base).toContain('doneProperty: note.done');
    expect(base).toContain('totalProperty: note.total');
  });

  it('keeps the DataviewJS recipe fence intact', () => {
    const recipe = readExample('dataviewjs-progress.md');
    expect(recipe).toContain('```dataviewjs');
    expect(recipe).toContain('dv.current()');
    expect(recipe).toContain('total > 0');
  });
});
