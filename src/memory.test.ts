/**
 * Unit tests for the persistence layer.
 * A tiny in-memory fake adapter replaces Obsidian's `DataAdapter`, so no
 * module mocking is required here.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  MEMORY_FILE_NAME,
  ProgressMemoryStore,
  memoryFilePath,
  parseMemoryData,
  toMemoryEntry,
  type MinimalDataAdapter,
} from './memory';

/** In-memory DataAdapter fake recording every write for assertions. */
function createFakeAdapter(initialContent?: string): MinimalDataAdapter & {
  written: string[];
} {
  const written: string[] = [];
  return {
    written,
    exists: () => Promise.resolve(initialContent !== undefined),
    read: () => Promise.resolve(initialContent ?? ''),
    write: (_path: string, data: string) => {
      written.push(data);
      return Promise.resolve();
    },
  };
}

describe('memoryFilePath', () => {
  it('joins the plugin dir with the file name', () => {
    expect(memoryFilePath('.obsidian/plugins/progress-bar-plugin')).toBe(
      `.obsidian/plugins/progress-bar-plugin/${MEMORY_FILE_NAME}`
    );
  });

  it('tolerates trailing slashes and empty dirs', () => {
    expect(memoryFilePath('plugins/foo/')).toBe(
      `plugins/foo/${MEMORY_FILE_NAME}`
    );
    expect(memoryFilePath('')).toBe(MEMORY_FILE_NAME);
  });
});

describe('toMemoryEntry', () => {
  it('accepts well-formed entries', () => {
    expect(toMemoryEntry({ date: '2026-08-26', progress: 3 })).toEqual({
      date: '2026-08-26',
      progress: 3,
    });
  });

  it('rejects malformed entries instead of trusting them', () => {
    expect(toMemoryEntry(null)).toBeUndefined();
    expect(toMemoryEntry('nope')).toBeUndefined();
    expect(toMemoryEntry({ date: 42, progress: 3 })).toBeUndefined();
    expect(toMemoryEntry({ date: '2026-08-26' })).toBeUndefined();
    expect(toMemoryEntry({ progress: 'many' })).toBeUndefined();
  });

  it('keeps only well-formed history days', () => {
    expect(
      toMemoryEntry({
        date: '2026-08-26',
        progress: 3,
        history: {
          '2026-08-25': 2,
          'not-a-date': 9,
          '2026-08-24': 'lots',
          '2026-08-23': -1, // paused-day sentinel: kept on purpose
          '2026-08-22': -5, // other negatives: dropped
        },
      })
    ).toEqual({
      date: '2026-08-26',
      progress: 3,
      history: { '2026-08-25': 2, '2026-08-23': -1 },
    });
    // Legacy entries without history stay valid.
    expect(toMemoryEntry({ date: '2026-08-26', progress: 1 })).toEqual({
      date: '2026-08-26',
      progress: 1,
    });
  });
});

describe('parseMemoryData', () => {
  it('parses valid content and skips malformed entries', () => {
    const data = parseMemoryData(
      JSON.stringify({
        good: { date: '2026-08-26', progress: 7 },
        bad: { whatever: true },
      })
    );
    expect(data).toEqual({
      good: { date: '2026-08-26', progress: 7 },
    });
  });

  it('degrades arrays and primitives to an empty store', () => {
    expect(parseMemoryData('[1,2]')).toEqual({});
    expect(parseMemoryData('42')).toEqual({});
    expect(parseMemoryData('"str"')).toEqual({});
  });
});

describe('ProgressMemoryStore', () => {
  it('returns an empty store when the file does not exist', async () => {
    const adapter = createFakeAdapter(undefined);
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');
    await expect(store.load()).resolves.toEqual({});
  });

  it('survives corrupted JSON by returning an empty store', async () => {
    const warnSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const adapter = createFakeAdapter('{not json!');
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');
    await expect(store.load()).resolves.toEqual({});
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('updateEntry reads, modifies and writes back atomically', async () => {
    const adapter = createFakeAdapter(
      JSON.stringify({
        'note.md-Water': { date: '2026-01-01', progress: 1 },
      })
    );
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');

    await store.updateEntry('note.md-Water', (current) => ({
      date: '2026-08-26',
      progress: (current?.progress ?? 0) + 1,
    }));

    expect(adapter.written).toHaveLength(1);
    const saved = JSON.parse(adapter.written[0] ?? '{}') as Record<
      string,
      { date: string; progress: number }
    >;
    expect(saved['note.md-Water']).toEqual({
      date: '2026-08-26',
      progress: 2,
    });
  });

  it('pruneOldEntries removes entries from other days only', async () => {
    const adapter = createFakeAdapter(
      JSON.stringify({
        keepMe: { date: '2026-08-26', progress: 5 },
        dropMe: { date: '2026-08-25', progress: 9 },
        dropMeToo: { date: '2025-12-31', progress: 1 },
      })
    );
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');

    await expect(store.pruneOldEntries('2026-08-26')).resolves.toBe(2);

    const saved = JSON.parse(adapter.written[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(Object.keys(saved)).toEqual(['keepMe']);
  });

  it('recordProgress backfills history without overwriting today', async () => {
    const adapter = createFakeAdapter(
      JSON.stringify({
        'note.md-Water': {
          date: '2026-08-26',
          progress: 50,
          history: { '2026-08-26': 50 },
        },
      })
    );
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');

    // Backfill yesterday: history grows, today's entry is untouched.
    await store.recordProgress('note.md-Water', '2026-08-25', 30);
    let saved = JSON.parse(adapter.written[0] ?? '{}') as Record<
      string,
      { date: string; progress: number; history: Record<string, number> }
    >;
    expect(saved['note.md-Water']?.date).toBe('2026-08-26');
    expect(saved['note.md-Water']?.progress).toBe(50);
    expect(saved['note.md-Water']?.history).toEqual({
      '2026-08-25': 30,
      '2026-08-26': 50,
    });
  });

  it('pruneOldEntries keeps entries that carry history', async () => {
    const adapter = createFakeAdapter(
      JSON.stringify({
        withHistory: {
          date: '2026-08-20',
          progress: 3,
          history: { '2026-08-20': 3 },
        },
        legacyOld: { date: '2026-08-20', progress: 3 },
      })
    );
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');
    await expect(store.pruneOldEntries('2026-08-26')).resolves.toBe(1);
    const saved = JSON.parse(adapter.written[0] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(Object.keys(saved)).toEqual(['withHistory']);
  });

  it('serializes concurrent updates so no entry is lost (dialectic race)', async () => {
    // Delayed adapter widens the load→save window: without the
    // store's write queue these interleavings drop entries.
    let content: string | undefined;
    const delay = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const adapter: MinimalDataAdapter = {
      exists: () => Promise.resolve(content !== undefined),
      read: async () => {
        await delay(15);
        return content ?? '';
      },
      write: async (_path: string, data: string) => {
        await delay(15);
        content = data;
      },
    };
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');
    await Promise.all([
      store.updateEntry('note-A', () => ({ date: '2026-08-26', progress: 11 })),
      store.updateEntry('note-B', () => ({ date: '2026-08-26', progress: 22 })),
      store.recordProgress('note-C', '2026-08-26', 33),
    ]);
    const saved = JSON.parse(content ?? '{}') as Record<string, unknown>;
    expect(Object.keys(saved).sort()).toEqual(['note-A', 'note-B', 'note-C']);
  });

  it('pruneOldEntries does not rewrite the file when nothing changed', async () => {
    const adapter = createFakeAdapter(
      JSON.stringify({ fresh: { date: '2026-08-26', progress: 1 } })
    );
    const store = new ProgressMemoryStore(adapter, 'plugin-dir');
    await expect(store.pruneOldEntries('2026-08-26')).resolves.toBe(0);
    expect(adapter.written).toHaveLength(0);
  });
});
