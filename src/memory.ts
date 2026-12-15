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

import { recordHistoryValue, todayISO, weekKeyOf } from './utils';
import { type MemoryData, type MemoryEntry } from './types';

/** Name of the persistence file living next to the built plugin. */
export const MEMORY_FILE_NAME = 'progressBarMemory.json';

/** Minimal slice of Obsidian's `DataAdapter` used by the store. */
export interface MinimalDataAdapter {
  exists(normalizedPath: string): Promise<boolean>;
  read(normalizedPath: string): Promise<string>;
  write(normalizedPath: string, data: string): Promise<void>;
  remove?(normalizedPath: string): Promise<void>;
}

/** Backup slots kept next to the memory file (last 5 previous contents). */
const BACKUP_COUNT = 5;
function backupPath(pluginDir: string, slot: number): string {
  const cleanDir = pluginDir.replace(/\/+$/, '');
  const name = `progressBarMemory.backup-${slot}.json`;
  return cleanDir === '' ? name : `${cleanDir}/${name}`;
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
  // NOTE: no early return here — meta parsing below must run for
  // history-less entries too, or snapshots silently vanish on reload
  // (dialectic R5 D1-class bug, caught by the round-trip test).
  const entry: MemoryEntry = { date, progress };
  const rawHistory = fields.get('history');
  if (
    typeof rawHistory === 'object' &&
    rawHistory !== null &&
    !Array.isArray(rawHistory)
  ) {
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
    entry.history = history;
  }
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
  const invert = fields.get('invert');
  if (typeof invert === 'boolean') {
    entry.invert = invert;
  }
  const sourceMode = fields.get('sourceMode');
  if (
    sourceMode === 'manual' ||
    sourceMode === 'time' ||
    sourceMode === 'tasks' ||
    sourceMode === 'property' ||
    sourceMode === 'rollup' ||
    sourceMode === 'table'
  ) {
    entry.sourceMode = sourceMode;
  }
  const name = fields.get('name');
  if (typeof name === 'string' && name !== '') {
    entry.name = name;
  }
  const initial = fields.get('initial');
  if (typeof initial === 'number' && Number.isFinite(initial) && initial >= 0) {
    entry.initial = initial;
  }
  const entryId = fields.get('id');
  if (typeof entryId === 'string' && entryId !== '') {
    entry.id = entryId;
  }
  const minimum = fields.get('minimum');
  if (typeof minimum === 'boolean') {
    entry.minimum = minimum;
  }
  const lifeFrom = fields.get('lifeFrom');
  if (typeof lifeFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lifeFrom)) {
    entry.lifeFrom = lifeFrom;
  }
  const lifeTo = fields.get('lifeTo');
  if (typeof lifeTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lifeTo)) {
    entry.lifeTo = lifeTo;
  }
  const rawDefinitions = fields.get('definitions');
  if (
    typeof rawDefinitions === 'object' &&
    rawDefinitions !== null &&
    !Array.isArray(rawDefinitions)
  ) {
    const definitions: NonNullable<MemoryEntry['definitions']> = {};
    for (const [day, def] of Object.entries(
      rawDefinitions as Record<string, unknown>
    )) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        typeof def !== 'object' ||
        def === null
      ) {
        continue;
      }
      const fieldsOfDef = def as Record<string, unknown>;
      const parsed: {
        total?: number;
        cadence?: 'daily' | 'weekly';
        invert?: boolean;
      } = {};
      const defTotal = fieldsOfDef['total'];
      if (
        typeof defTotal === 'number' &&
        Number.isFinite(defTotal) &&
        defTotal > 0
      ) {
        parsed.total = defTotal;
      }
      const defCadence = fieldsOfDef['cadence'];
      if (defCadence === 'daily' || defCadence === 'weekly') {
        parsed.cadence = defCadence;
      }
      const defInvert = fieldsOfDef['invert'];
      if (typeof defInvert === 'boolean') {
        parsed.invert = defInvert;
      }
      if (Object.keys(parsed).length > 0) {
        definitions[day] = parsed;
      }
    }
    if (Object.keys(definitions).length > 0) {
      entry.definitions = definitions;
    }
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

  /**
   * Load for a read-modify-write cycle. Returns null when the file
   * EXISTS but cannot be read/parsed — callers must abort the write
   * instead of saving a map built on {} (one transient read failure
   * would otherwise wipe every other bar's history: dialectic G2).
   * A missing file is a legitimately empty store.
   */
  private async loadForWrite(): Promise<MemoryData | null> {
    try {
      const filePath = memoryFilePath(this.pluginDir);
      if (!(await this.adapter.exists(filePath))) {
        return {};
      }
      return parseMemoryData(await this.adapter.read(filePath));
    } catch (error) {
      console.error(
        `[progress-bar-plugin] Failed to read ${MEMORY_FILE_NAME} for writing:`,
        error
      );
      return null;
    }
  }

  /**
   * Persist the full memory map with backup rotation + write-verify.
   * Before overwriting, the previous content rotates through
   * backup-1..5 slots. After writing, the file is re-read and must
   * parse back to the same data; on mismatch the previous content
   * is restored. Returns false on any failure (never throws).
   */
  async save(data: MemoryData): Promise<boolean> {
    const filePath = memoryFilePath(this.pluginDir);
    const serialized = JSON.stringify(data, null, 2);
    let previousRaw: string | undefined;
    try {
      if (await this.adapter.exists(filePath)) {
        previousRaw = await this.adapter.read(filePath);
      }
    } catch (error) {
      console.error(
        `[progress-bar-plugin] Aborting save — cannot read current ${MEMORY_FILE_NAME}:`,
        error
      );
      return false;
    }
    try {
      if (previousRaw !== undefined && previousRaw !== serialized) {
        for (let slot = BACKUP_COUNT; slot >= 2; slot--) {
          const from = backupPath(this.pluginDir, slot - 1);
          if (await this.adapter.exists(from)) {
            await this.adapter.write(
              backupPath(this.pluginDir, slot),
              await this.adapter.read(from)
            );
          }
        }
        await this.adapter.write(backupPath(this.pluginDir, 1), previousRaw);
      }
      await this.adapter.write(filePath, serialized);
      const readBack = await this.adapter.read(filePath);
      const parsedBack: unknown = JSON.parse(readBack);
      const verified = JSON.stringify(parsedBack) === JSON.stringify(data);
      if (!verified) {
        console.error(
          `[progress-bar-plugin] Write verification failed for ${MEMORY_FILE_NAME}; restoring previous content`
        );
        if (previousRaw !== undefined) {
          await this.adapter.write(filePath, previousRaw);
        }
        return false;
      }
      return true;
    } catch (error) {
      console.error(
        `[progress-bar-plugin] Failed to write ${MEMORY_FILE_NAME}:`,
        error
      );
      return false;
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
      const data = await this.loadForWrite();
      if (data === null) {
        // Preserve the existing file byte-for-byte: throwing here is
        // what stops a transient read failure from becoming a wipe.
        throw new Error(
          `${MEMORY_FILE_NAME} could not be read; write aborted to preserve existing data`
        );
      }
      data[memoryKey] = update(data[memoryKey]);
      if (!(await this.save(data))) {
        throw new Error(`${MEMORY_FILE_NAME} write failed verification`);
      }
    });
  }

  /**
   * Record `value` for `date` in the entry's history (and as today's
   * progress when `date` is today, handled by the caller via
   * {@link updateEntry} semantics here: date/progress always advance
   * to the recorded day so backfilled days stay in history only).
   * History is capped by {@link recordHistoryValue}.
   */
  /**
   * Compute-then-record inside the write queue: the callback sees
   * the freshest entry (never a stale snapshot taken before a
   * vault scan), and returning null refuses the write entirely.
   * The result is clamped to [0, meta.total] when a total is given.
   */
  async computeAndRecord(
    memoryKey: string,
    date: string,
    compute: (current: MemoryEntry | undefined) => number | null,
    meta?: {
      graceDays?: number;
      total?: number;
      cadence?: 'daily' | 'weekly';
      invert?: boolean;
      sourceMode?:
        'manual' | 'time' | 'tasks' | 'property' | 'rollup' | 'table';
      name?: string;
      initial?: number;
      minimum?: boolean;
      id?: string | undefined;
      lifeFrom?: string;
      lifeTo?: string;
    }
  ): Promise<{ status: 'recorded'; value: number } | { status: 'refused' }> {
    return this.enqueue(async () => {
      const data = await this.loadForWrite();
      if (data === null) {
        throw new Error(
          `${MEMORY_FILE_NAME} could not be read; write aborted to preserve existing data`
        );
      }
      const current = data[memoryKey];
      const computed = compute(current);
      if (computed === null) {
        return { status: 'refused' } as const;
      }
      const clamped =
        meta?.total !== undefined
          ? Math.min(meta.total, Math.max(0, computed))
          : Math.max(0, computed);
      const history = recordHistoryValue(current?.history ?? {}, date, clamped);
      const currentKey =
        (meta?.cadence ?? current?.cadence) === 'weekly'
          ? weekKeyOf(todayISO())
          : todayISO();
      const entry: MemoryEntry =
        date === currentKey
          ? { date, progress: clamped, history }
          : {
              date: current?.date ?? date,
              progress: current?.progress ?? clamped,
              history,
            };
      const graceDays = meta?.graceDays ?? current?.graceDays;
      if (graceDays !== undefined) entry.graceDays = graceDays;
      const total = meta?.total ?? current?.total;
      if (total !== undefined) entry.total = total;
      const cadence = meta?.cadence ?? current?.cadence;
      if (cadence !== undefined) entry.cadence = cadence;
      const invert = meta?.invert ?? current?.invert;
      if (invert !== undefined) entry.invert = invert;
      const sourceMode = meta?.sourceMode ?? current?.sourceMode;
      if (sourceMode !== undefined) entry.sourceMode = sourceMode;
      const entryName = meta?.name ?? current?.name;
      if (entryName !== undefined) entry.name = entryName;
      const initial = meta?.initial ?? current?.initial;
      if (initial !== undefined) entry.initial = initial;
      const entryMinimum = meta?.minimum ?? current?.minimum;
      if (entryMinimum !== undefined) entry.minimum = entryMinimum;
      const entryId = meta?.id ?? current?.id;
      if (entryId !== undefined) entry.id = entryId;
      const lifeFrom = meta?.lifeFrom ? meta.lifeFrom : current?.lifeFrom;
      if (lifeFrom !== undefined) entry.lifeFrom = lifeFrom;
      const lifeTo = meta?.lifeTo ? meta.lifeTo : current?.lifeTo;
      if (lifeTo !== undefined) entry.lifeTo = lifeTo;
      if (
        meta?.total !== undefined ||
        meta?.cadence !== undefined ||
        meta?.invert !== undefined
      ) {
        entry.definitions = {
          ...(current?.definitions ?? {}),
          [date]: {
            ...(meta.total !== undefined ? { total: meta.total } : {}),
            ...(meta.cadence !== undefined ? { cadence: meta.cadence } : {}),
            ...(meta.invert !== undefined ? { invert: meta.invert } : {}),
          },
        };
      }
      data[memoryKey] = entry;
      if (!(await this.save(data))) {
        throw new Error(`${MEMORY_FILE_NAME} write failed verification`);
      }
      return { status: 'recorded', value: clamped } as const;
    });
  }

  async recordProgress(
    memoryKey: string,
    date: string,
    value: number,
    meta?: {
      graceDays?: number;
      total?: number;
      cadence?: 'daily' | 'weekly';
      invert?: boolean;
      sourceMode?:
        'manual' | 'time' | 'tasks' | 'property' | 'rollup' | 'table';
      name?: string;
      initial?: number;
      minimum?: boolean;
      id?: string | undefined;
      lifeFrom?: string;
      lifeTo?: string;
    }
  ): Promise<void> {
    await this.updateEntry(memoryKey, (current) => {
      const history = recordHistoryValue(current?.history ?? {}, date, value);
      // Advance the live entry only when recording the CURRENT key
      // for this bar's cadence (today, or this week's Monday). The
      // old `date === todayISO()` test froze weekly bars at their
      // first-clicked value: Monday keys never equal today except
      // on Mondays (dialectic round-2 decisive defect).
      const currentKey =
        (meta?.cadence ?? current?.cadence) === 'weekly'
          ? weekKeyOf(todayISO())
          : todayISO();
      // Paused (-1) is a history sentinel, never a live progress:
      // it must not overwrite entry.date/progress (session vs reload
      // divergence, dialectic R3 S4).
      const entry: MemoryEntry =
        date === currentKey && value !== -1
          ? { date, progress: value, history }
          : {
              date: current?.date ?? date,
              progress: current?.progress ?? (value === -1 ? 0 : value),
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
      const invert = meta?.invert ?? current?.invert;
      if (invert !== undefined) {
        entry.invert = invert;
      }
      const sourceMode = meta?.sourceMode ?? current?.sourceMode;
      if (sourceMode !== undefined) {
        entry.sourceMode = sourceMode;
      }
      const entryName = meta?.name ?? current?.name;
      if (entryName !== undefined) {
        entry.name = entryName;
      }
      const initial = meta?.initial ?? current?.initial;
      if (initial !== undefined) {
        entry.initial = initial;
      }
      const entryMinimum = meta?.minimum ?? current?.minimum;
      if (entryMinimum !== undefined) {
        entry.minimum = entryMinimum;
      }
      const entryId = meta?.id ?? current?.id;
      if (entryId !== undefined) {
        entry.id = entryId;
      }
      const lifeFrom = meta?.lifeFrom ? meta.lifeFrom : current?.lifeFrom;
      if (lifeFrom !== undefined) {
        entry.lifeFrom = lifeFrom;
      }
      const lifeTo = meta?.lifeTo ? meta.lifeTo : current?.lifeTo;
      if (lifeTo !== undefined) {
        entry.lifeTo = lifeTo;
      }
      if (
        meta?.total !== undefined ||
        meta?.cadence !== undefined ||
        meta?.invert !== undefined
      ) {
        entry.definitions = {
          ...(current?.definitions ?? {}),
          [date]: {
            ...(meta.total !== undefined ? { total: meta.total } : {}),
            ...(meta.cadence !== undefined ? { cadence: meta.cadence } : {}),
            ...(meta.invert !== undefined ? { invert: meta.invert } : {}),
          },
        };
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
      const loaded = await this.loadForWrite();
      if (loaded === null) {
        return 0; // never prune on top of an unreadable file
      }
      const data = loaded;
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

      if (pruned > 0 && !(await this.save(kept))) {
        return 0;
      }
      return pruned;
    });
  }
}
