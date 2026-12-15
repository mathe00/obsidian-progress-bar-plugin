/**
 * Tests for Live Preview fence discovery and decoration building.
 */

import { describe, expect, it } from 'vitest';
import { buildDecorations, findProgressFences } from './live-preview';
import type { ProgressBarHost } from './progress-bar';
import { ProgressMemoryStore, type MinimalDataAdapter } from './memory';
import { createDefaultSettings } from './types';

function fakeHost(): ProgressBarHost {
  let content: string | undefined;
  const adapter: MinimalDataAdapter = {
    exists: () => Promise.resolve(content !== undefined),
    read: () => Promise.resolve(content ?? ''),
    write: (_path: string, data: string) => {
      content = data;
      return Promise.resolve();
    },
  };
  return {
    settings: createDefaultSettings(),
    memory: new ProgressMemoryStore(adapter, ''),
  };
}

describe('findProgressFences', () => {
  it('finds single and group fences with ranges', () => {
    const text = [
      '# Note',
      '```progress-bar',
      'name: A',
      '```',
      'text',
      '```progress-bars',
      'title: G',
      '---',
      'name: B',
      '```',
    ].join('\n');
    const fences = findProgressFences(text);
    expect(fences).toHaveLength(2);
    expect(fences[0]?.kind).toBe('single');
    expect(fences[1]?.kind).toBe('group');
    expect(text.slice(fences[0]?.from, fences[0]?.to)).toContain(
      '```progress-bar'
    );
  });

  it('tolerates CRLF fences', () => {
    const text = '```progress-bar\r\nname: A\r\n```';
    expect(findProgressFences(text)).toHaveLength(1);
  });
});

describe('buildDecorations', () => {
  it('builds one replacement per fence', () => {
    const host = fakeHost();
    const decos = buildDecorations(
      '```progress-bar\nname: A\n```\n\n```progress-bar\nname: B\n```',
      host,
      'notes/x.md'
    );
    expect(decos.size).toBe(2);
  });
});
