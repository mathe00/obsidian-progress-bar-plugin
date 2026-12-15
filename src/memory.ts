/**
 * Daily progress persistence layer.
 *
 * Replaces the legacy direct `fs` usage with Obsidian's vault adapter API:
 * - works identically on desktop and mobile,
 * - paths are resolved relative to the plugin folder declared in the manifest,
 * - corrupted or missing files degrade gracefully to an empty store.
 *
 * The store only depends on a structural subset of Obsidian's `DataAdapter`,
 * so unit tests can pass a plain fake without mocking the `obsidian` module.
 */

import { recordHistoryValue, todayISO } from './utils';
import { type MemoryData, type MemoryEntry } from './types';

/** Name of the persistence file living next to the built plugin. */
export const MEMORY_FILE_NAME = 'progressBarMemory.json';

/** Minimal slice of Obsidian's `DataAdapter` used by the store. */
export interface MinimalDataAdapter {
  exists(normalizedPath: string): Promise<boolean>;
  read(normalizedPath: string): Promise<string>;
  write(normalizedPath: string, data: string): Promise<void>;
}

/** Build the vault-normalized path of the memory file inside `pluginDir`. */
export function memoryFilePath(pluginDir: string): string {
  const cleanDir = pluginDir.replace(/\/+$/, '');
  return cleanDir === '' ? MEMORY_FILE_NAME : `${cleanDir}/${MEMORY_FILE_NAME}`;
}

/**
 * Coerce an unknown parsed JSON value into a {@link MemoryEntry}.
 * Returns `undefined` for anything missing required fields or wrong types.
 */
export function toMemoryEntry(value: unknown): MemoryEntry | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const fields = new Map(Object.entries(value as Record<string, unknown>));
  const date = fields.get('date');
  const progress = fields.get('progress');
  if (typeof date !== 'string' || typeof progress !== 'number') {
    return undefined;
  }
  // History is optional (older files): keep only well-formed entries.
  const rawHistory = fields.get('history');
  if (
    typeof rawHistory !== 'object' ||
    rawHistory === null ||
    Array.isArray(rawHistory)
  ) {
    return { date, progress };
  }
  const history: Record<string, number> = {};
  for (const [day, value] of Object.entries(
    rawHistory as Record<string, unknown>
  )) {
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (value >= 0 || value === -1) // -1 = explicitly paused day
    ) {
      history[day] = value;
    }
  }
  const entry: MemoryEntry = { date, progress, history };
  const grace = fields.get('graceDays');
  if (typeof grace === 'number' && Number.isFinite(grace) && grace >= 0) {
    entry.graceDays = Math.floor(grace);
  }
  const total = fields.get('total');
  if (typeof total === 'number' && Number.isFinite(total) && total > 0) {
    entry.total = total;
  }
  const cadence = fields.get('cadence');
  if (cadence === 'weekly' || cadence === 'daily') {
    entry.cadence = cadence;
  }
  return entry;
}

/**
 * Parse raw file content into validated {@link MemoryData}.
 * Invalid JSON propagates (the caller handles it); individually malformed
 * entries are skipped so one bad key cannot wipe out valid progress.
 */
export function parseMemoryData(content: string): MemoryData {
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }

  const data: MemoryData = {};
  for (const [key, rawEntry] of Object.entries(
    parsed as Record<string, unknown>
  )) {
    const entry = toMemoryEntry(rawEntry);
    if (entry !== undefined) {
      data[key] = entry;
    }
  }
  return data;
}

/** Read/write access to the per-day progress memory. */
export class ProgressMemoryStore {
  /**
   * Write serialization queue. Every read-modify-write cycle runs
   * inside this chain: without it, concurrent bars (derived bars
   * snapshot on every render, clicks fire-and-forget) interleaved
   * load→save cycles and silently dropped each other's entries
   * (dialectic round-1 crux 1, reproduced with a delayed adapter).
   */
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly adapter: MinimalDataAdapter,
    private readonly pluginDir: string
  ) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(operation, operation);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /** Load the full memory map; never throws - failures yield an empty store. */
  async load(): Promise<MemoryData> {
    try {
      const filePath = memoryFilePath(this.pluginDir);
      const exists = await this.adapter.exists(filePath);
      if (!exists) {
        return {};
      }
      const content = await this.adapter.read(filePath);
      return parseMemoryData(content);
    } catch (error) {
      console.error(
        `[progress-bar-plugin] Failed to read ${MEMORY_FILE_NAME}:`,
        error
      );
      return {};
    }
  }

  /** Persist the full memory map; failures are logged, not thrown. */
  async save(data: MemoryData): Promise<void> {
    try {
      await this.adapter.write(
        memoryFilePath(this.pluginDir),
        JSON.stringify(data, null, 2)
      );
    } catch (error) {
      console.error(
        `[progress-bar-plugin] Failed to write ${MEMORY_FILE_NAME}:`,
        error
      );
    }
  }

  /**
   * Read-modify-write a single entry under `memoryKey`.
   *
   * @param memoryKey stable identifier (`<notePath>-<barName>`)
   * @param update receives the current entry (or `undefined`) and returns
   *               the entry to persist
   */
  async updateEntry(
    memoryKey: string,
    update: (current: MemoryEntry | undefined) => MemoryEntry
  ): Promise<void> {
    await this.enqueue(async () => {
      const data = await this.load();
      data[memoryKey] = update(data[memoryKey]);
      await this.save(data);
    });
  }

  /**
   * Record `value` for `date` in the entry's history (and as today's
   * progress when `date` is today, handled by the caller via
   * {@link updateEntry} semantics here: date/progress always advance
   * to the recorded day so backfilled days stay in history only).
   * History is capped by {@link recordHistoryValue}.
   */
  async recordProgress(
    memoryKey: string,
    date: string,
    value: number,
    meta?: { graceDays?: number; total?: number; cadence?: 'daily' | 'weekly' }
  ): Promise<void> {
    await this.updateEntry(memoryKey, (current) => {
      const history = recordHistoryValue(current?.history ?? {}, date, value);
      // Backfills (past dates) touch history only: overwriting the
      // entry date/progress would make today's saved value vanish.
      const entry: MemoryEntry =
        date === todayISO()
          ? { date, progress: value, history }
          : {
              date: current?.date ?? date,
              progress: current?.progress ?? value,
              history,
            };
      const graceDays = meta?.graceDays ?? current?.graceDays;
      if (graceDays !== undefined) {
        entry.graceDays = graceDays;
      }
      const total = meta?.total ?? current?.total;
      if (total !== undefined) {
        entry.total = total;
      }
      const cadence = meta?.cadence ?? current?.cadence;
      if (cadence !== undefined) {
        entry.cadence = cadence;
      }
      return entry;
    });
  }

  /**
   * Drop stale entries: legacy date-only entries from before today.
   * Entries carrying recorded history are NEVER pruned for age alone
   * (their history is the longitudinal record; per-bar history is
   * capped at 366 days on write) — pruning them at startup would wipe
   * every bar's history each morning.
   * Rebuilds the map instead of deleting keys dynamically.
   *
   * @returns the number of pruned entries
   */
  async pruneOldEntries(today: string = todayISO()): Promise<number> {
    return this.enqueue(async () => {
      const data = await this.load();
      const kept: MemoryData = {};
      let pruned = 0;

      for (const [key, entry] of Object.entries(data)) {
        const hasHistory =
          entry.history !== undefined && Object.keys(entry.history).length > 0;
        if (entry.date === today || hasHistory) {
          kept[key] = entry;
        } else {
          pruned += 1;
        }
      }

      if (pruned > 0) {
        await this.save(kept);
      }
      return pruned;
    });
  }
}
