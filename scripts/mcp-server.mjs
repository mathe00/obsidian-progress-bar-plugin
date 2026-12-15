#!/usr/bin/env node
/**
 * Minimal bounded MCP server for Interactive Progress Bar data.
 *
 * Transport: stdio, newline-delimited JSON-RPC 2.0 (MCP 2024-11-05).
 * Data: the plugin's progressBarMemory.json inside a vault.
 *   node scripts/mcp-server.mjs [plugin-dir]
 *   PB_PLUGIN_DIR=/path/to/<vault>/.obsidian/plugins/interactive-progress-bar-plugin node scripts/mcp-server.mjs
 *
 * Bounded-write contract (mirrors the in-app commands): tools can
 * list bars, log a value for today, and export history. There is
 * deliberately NO delete/remove tool — an agent connected here can
 * never erase a bar or its history.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const pluginDir =
  process.argv[2] ??
  process.env.PB_PLUGIN_DIR ??
  join(process.cwd(), '.obsidian/plugins/interactive-progress-bar-plugin');
const memoryPath = join(pluginDir, 'progressBarMemory.json');

function todayISO(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function readMemory() {
  if (!existsSync(memoryPath)) return {};
  try {
    return JSON.parse(readFileSync(memoryPath, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Strict read for write paths: distinguishes a missing file ({} is
 * legitimate) from an unreadable/corrupt one (null) — the plugin's
 * loadForWrite contract, mirrored so a transient failure can never
 * become a whole-file wipe from this writer either.
 */
function readMemoryStrict() {
  if (!existsSync(memoryPath)) return { ok: true, data: {}, raw: undefined };
  try {
    const raw = readFileSync(memoryPath, 'utf8');
    return { ok: true, data: JSON.parse(raw), raw };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

function sanitizeName(name) {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, '');
}

function legacyBarName(key) {
  const idx = key.lastIndexOf('.md-');
  return idx >= 0 ? key.slice(idx + 4) : key;
}

function writeMemory(data) {
  writeFileSync(memoryPath, JSON.stringify(data, null, 2));
}

function weekKeyOf(dateISO) {
  const [y, m, d] = dateISO.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return todayISO(date);
}

function dateKeyFor(entry) {
  const today = todayISO();
  return entry?.cadence === 'weekly' ? weekKeyOf(today) : today;
}

function readVacationRanges() {
  try {
    const raw = readFileSync(join(pluginDir, 'data.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const text = typeof parsed?.vacationRanges === 'string' ? parsed.vacationRanges : '';
    const ranges = [];
    for (const part of text.split(',')) {
      const m = /^\s*(\d{4}-\d{2}-\d{2})\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(part);
      if (m && m[1] <= m[2]) ranges.push({ start: m[1], end: m[2] });
    }
    return ranges;
  } catch {
    return [];
  }
}

/**
 * Global graceDays from plugin settings (data.json), mirroring the
 * plugin's `entry.graceDays ?? settings.graceDays` fallback: a legacy
 * entry without its own snapshot must streak exactly like the in-app
 * legend, not with a hard zero (dialectic R6 probe P2: 1 vs 3).
 */
function readGlobalGraceDays() {
  try {
    const raw = readFileSync(join(pluginDir, 'data.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const grace = parsed?.graceDays;
    return typeof grace === 'number' && Number.isFinite(grace) && grace >= 0
      ? grace
      : 0;
  } catch {
    return 0;
  }
}

function streakOf(entry, grace = 0, vacations = []) {
  const history = entry?.history ?? {};
  const invert = entry?.invert ?? false;
  const total = entry?.total;
  const step = entry?.cadence === 'weekly' ? 7 : 1;
  let streak = 0;
  let misses = 0;
  const d = new Date();
  if (step === 7) {
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  }
  for (let i = 0; i < Math.floor(366 / step); i++) {
    const key = todayISO(d);
    const value = history[key];
    const dayDef = entry?.definitions?.[key];
    const dayInvert = dayDef?.invert ?? invert;
    const dayTotal = dayDef?.total ?? total;
    const active =
      value !== undefined &&
      (dayInvert
        ? dayTotal !== undefined
          ? value < dayTotal
          : value === 0
        : value > 0);
    const lifeFrom = entry?.lifeFrom ?? '';
    const lifeTo = entry?.lifeTo ?? '';
    const outsideLife =
      (lifeFrom !== '' && key < lifeFrom) || (lifeTo !== '' && key > lifeTo);
    const weekEnd = todayISO(new Date(d.getTime() + (step - 1) * 86400000));
    const onVacation =
      vacations.some((r) => key >= r.start && key <= r.end) ||
      (step > 1 && vacations.some((r) => key <= r.end && weekEnd >= r.start));
    if (outsideLife) {
      if (lifeFrom !== '' && key < lifeFrom) break;
      // after-life days: skip without counting or consuming grace
    } else if (value === -1 || onVacation) {
      // paused/vacation: neither counts nor consumes grace
    } else if (active) {
      streak += 1;
    } else if (i === 0) {
      d.setDate(d.getDate() - step);
      continue;
    } else if (streak > 0) {
      misses += 1;
      if (misses > grace) break;
    } else {
      break;
    }
    d.setDate(d.getDate() - step);
  }
  return streak;
}

function textResult(text) {
  return { content: [{ type: 'text', text }] };
}

const tools = [
  {
    name: 'list_bars',
    description: 'List every recorded progress bar with today value and streak.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'log_progress',
    description:
      'Record progress for today on one named bar. Provide amount to add, value to set exactly, or done=true to complete it. Never deletes anything.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Bar name (key suffix after the last dash)' },
        amount: { type: 'number', description: 'Amount to add to today value' },
        value: { type: 'number', description: 'Exact value to set for today' },
        done: { type: 'boolean', description: 'Set to the bar total' },
      },
    },
  },
  {
    name: 'export_history',
    description: 'Markdown table of all bars: today value, streak, last 7 days.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function callTool(name, args) {
  const strict = readMemoryStrict();
  if (!strict.ok) {
    return textResult(
      `ERROR: memory file unreadable (${strict.error}) — refusing to report or overwrite from an empty snapshot`
    );
  }
  const data = strict.data;
  const today = todayISO();
  if (name === 'list_bars') {
    const globalGrace = readGlobalGraceDays();
    const lines = Object.keys(data)
      .sort()
      .map((key) => {
        const e = data[key];
        const entries = { graceDays: e?.graceDays ?? globalGrace };
        const hist = e?.history ?? {};
        const dk = dateKeyFor(e);
        const todayVal = hist[dk] ?? (e?.date === dk ? e.progress : '·');
        return `${key}: today=${todayVal} streak=${streakOf(e, entries.graceDays, readVacationRanges())}`;
      });
    return textResult(lines.length ? lines.join('\n') : 'no bars recorded');
  }
  if (name === 'export_history') {
    const globalGrace = readGlobalGraceDays();
    const rows = Object.keys(data)
      .sort()
      .map((key) => {
        const e = data[key];
        const hist = e?.history ?? {};
        const stepDays = e?.cadence === 'weekly' ? 7 : 1;
        const anchor = new Date();
        if (stepDays === 7) anchor.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
        const last7 = [];
        for (let i = 6; i >= 0; i--) {
          const d = new Date(anchor);
          d.setDate(d.getDate() - i * stepDays);
          last7.push(hist[todayISO(d)] ?? '·');
        }
        const dk = dateKeyFor(e);
        const todayVal = hist[dk] ?? (e?.date === dk ? e.progress : '·');
        return `| ${key} | ${todayVal} | ${streakOf(e, e?.graceDays ?? globalGrace, readVacationRanges())} | ${last7.join(', ')} |`;
      });
    return textResult(
      ['| Bar | Today | Streak (days) | Last 7 days |', '|---|---|---|---|', ...rows].join('\n')
    );
  }
  if (name === 'log_progress') {
    const barName = String(args?.name ?? '').trim();
    if (barName === '') return textResult('ERROR: name is required');
    // Exact bar-name resolution (never suffix guessing): stored name
    // snapshot first, else legacy key parsed at the ".md-" boundary.
    const wanted = sanitizeName(barName).toLowerCase();
    const matches = Object.keys(data).filter((k) => {
      const e = data[k];
      if (e?.id !== undefined && sanitizeName(e.id).toLowerCase() === wanted) {
        return true;
      }
      const resolved = e?.name ?? legacyBarName(k);
      return sanitizeName(resolved).toLowerCase() === wanted;
    });
    if (matches.length !== 1) {
      return textResult(
        matches.length === 0
          ? `ERROR: no bar named "${barName}"`
          : `ERROR: ambiguous name matches ${matches.length} bars`
      );
    }
    const key = matches[0];
    // Re-read immediately before writing and mutate the freshest
    // snapshot: narrows the cross-process lost-update window to the
    // read→write gap (the plugin re-reads inside its own queue, so
    // sequential use never loses updates; concurrent use is
    // documented as caller responsibility in the README). A failed
    // fresh re-read refuses the write outright — never fall back to
    // the stale snapshot, which would persist a one-entry map.
    const freshStrict = readMemoryStrict();
    if (!freshStrict.ok) {
      return textResult(
        `ERROR: memory file became unreadable (${freshStrict.error}) — write refused, file untouched`
      );
    }
    const fresh = freshStrict.data;
    const entry = fresh[key];
    if (entry === undefined) {
      return textResult(`ERROR: bar "${barName}" vanished between reads — write refused`);
    }
    if (entry.sourceMode !== undefined && entry.sourceMode !== 'manual') {
      return textResult(
        `ERROR: "${barName}" is a derived (read-only) bar — log against its source instead`
      );
    }
    const dateKey = dateKeyFor(entry);
    const histVal = entry.history?.[dateKey];
    const current =
      histVal !== undefined && histVal >= 0
        ? histVal
        : entry.date === dateKey
          ? entry.progress
          : (entry.initial ?? 0);
    const invert = entry.invert ?? false;
    const total = entry.total;
    let next;
    if (args?.done === true) next = invert ? 0 : (total ?? current);
    else if (typeof args?.value === 'number') next = args.value;
    else if (typeof args?.amount === 'number')
      next = current + (invert ? -args.amount : args.amount);
    else return textResult('ERROR: provide amount, value, or done=true');
    if (!Number.isFinite(next) || next < 0) {
      return textResult('ERROR: resulting value must be a finite number >= 0');
    }
    if (total !== undefined) next = Math.min(total, next);
    entry.history = { ...(entry.history ?? {}), [dateKey]: next };
    // Cap history at 366 days, mirroring the plugin store.
    const histKeys = Object.keys(entry.history).sort();
    if (histKeys.length > 366) {
      entry.history = Object.fromEntries(
        histKeys.slice(histKeys.length - 366).map((k) => [k, entry.history[k]])
      );
    }
    entry.date = dateKey;
    entry.progress = next;
    if (entry.name === undefined) entry.name = legacyBarName(key);
    fresh[key] = entry;
    writeMemory(fresh);
    // Write-verify: re-read and confirm our value landed; on mismatch
    // restore the pre-write bytes and report the failure honestly.
    const verify = readMemoryStrict();
    if (
      !verify.ok ||
      verify.data?.[key]?.history?.[dateKey] !== next ||
      verify.data?.[key]?.progress !== next
    ) {
      if (freshStrict.raw !== undefined) {
        writeFileSync(memoryPath, freshStrict.raw);
      }
      return textResult(
        'ERROR: write verification failed — previous file content restored'
      );
    }
    return textResult(`Logged ${next} for ${barName} (${key})`);
  }
  return textResult(`ERROR: unknown tool ${name}`);
}

function handle(message) {
  const { id, method, params } = message;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'interactive-progress-bar', version: '1.2.0' },
      });
    case 'notifications/initialized':
      return null;
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools });
    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      // Optional shared-secret gate: when PB_MCP_TOKEN is set on the
      // server, callers must pass the same token as `_token`.
      const expectedToken = process.env.PB_MCP_TOKEN;
      if (
        expectedToken !== undefined &&
        expectedToken !== '' &&
        args?._token !== expectedToken &&
        params?._token !== expectedToken
      ) {
        return reply(textResult('ERROR: unauthorized — PB_MCP_TOKEN mismatch'));
      }
      try {
        return reply(callTool(name, args));
      } catch (error) {
        return fail(-32603, `tool error: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    default:
      return id === undefined ? null : fail(-32601, `method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (trimmed === '') return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  const response = handle(message);
  if (response !== null) {
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
});
