/**
 * Unit tests for the pure helpers (parsing, templating, arithmetic).
 * These cover the exact spots where the legacy implementation had bugs.
 */

import { describe, expect, it } from 'vitest';
import {
  applyLegendTemplate,
  buildBarBlock,
  buildPdf,
  clampToTotal,
  countTasks,
  dailyNeeded,
  nextProgressAfterClick,
  paceFraction,
  paceLabel,
  parseBarGroup,
  parseBarSource,
  parseIntSafe,
  parseSentenceLog,
  parseValueMap,
  parseVacationRanges,
  percentOf,
  projectedEtaDate,
  recordHistoryValue,
  resolveBarOptions,
  sanitizeBarName,
  streakWithGrace,
  stripQuotes,
  hasValidStatusRule,
  statusForPercent,
  sumPropertyAcrossTag,
  timeFraction,
  todayISO,
  trendDelta,
  weekKeyOf,
} from './utils';
import { createDefaultSettings } from './types';

describe('todayISO', () => {
  it('formats the LOCAL calendar day as YYYY-MM-DD', () => {
    // Constructed in local time: 23:30 local must stay the same local
    // day in every timezone (UTC formatting would roll it over).
    expect(todayISO(new Date(2026, 7, 26, 23, 30))).toBe('2026-08-26');
    expect(todayISO(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05');
  });
});

describe('parseIntSafe', () => {
  it('parses plain integers', () => {
    expect(parseIntSafe('42')).toBe(42);
    expect(parseIntSafe(' -7 ')).toBe(-7);
  });

  it('returns undefined for missing or non-numeric input', () => {
    expect(parseIntSafe(undefined)).toBeUndefined();
    expect(parseIntSafe('')).toBeUndefined();
    expect(parseIntSafe('abc')).toBeUndefined();
  });

  it('tolerates trailing junk like legacy parseInt ("12px" -> 12)', () => {
    // Deliberate: keeps notes using values such as "50%" working exactly as
    // before the TypeScript rewrite.
    expect(parseIntSafe('12px')).toBe(12);
    expect(parseIntSafe('50%')).toBe(50);
  });
});

describe('stripQuotes', () => {
  it('removes one pair of matching surrounding quotes', () => {
    expect(stripQuotes('"hello"')).toBe('hello');
    expect(stripQuotes("'hello'")).toBe('hello');
  });

  it('keeps unquoted or unbalanced values untouched', () => {
    expect(stripQuotes('hello')).toBe('hello');
    expect(stripQuotes('"unbalanced')).toBe('"unbalanced');
    expect(stripQuotes("don't")).toBe("don't");
  });
});

describe('clampToTotal and percentOf', () => {
  it('clamps progress into [0, total]', () => {
    expect(clampToTotal(50, 100)).toBe(50);
    expect(clampToTotal(-5, 100)).toBe(0);
    expect(clampToTotal(150, 100)).toBe(100);
  });

  it('is safe for zero or negative totals (legacy divided by zero)', () => {
    expect(clampToTotal(10, 0)).toBe(0);
    expect(percentOf(10, 0)).toBe(0);
    expect(percentOf(10, -5)).toBe(0);
  });

  it('computes bounded percentages', () => {
    expect(percentOf(25, 200)).toBe(12.5);
    expect(percentOf(300, 200)).toBe(100);
  });
});

describe('nextProgressAfterClick', () => {
  it('increments and clamps to the total', () => {
    expect(nextProgressAfterClick(90, 10, 100)).toBe(100);
    expect(nextProgressAfterClick(95, 20, 100)).toBe(100);
  });

  it('stays clamped at the total once reached (never silently wraps to 0)', () => {
    expect(nextProgressAfterClick(100, 10, 100)).toBe(100);
    expect(nextProgressAfterClick(120, 10, 100)).toBe(100);
  });
});

describe('applyLegendTemplate', () => {
  const terms = { progressTerm: 'current_progress', totalTerm: 'total' };

  it('replaces both placeholders with rounded numbers', () => {
    expect(
      applyLegendTemplate('{current_progress}ml/{total}ml', 250.4, 3000, terms)
    ).toBe('250ml/3000ml');
  });

  it('supports custom term names from settings', () => {
    expect(
      applyLegendTemplate('done = {done}, remaining = {goal}', 2, 10, {
        progressTerm: 'done',
        totalTerm: 'goal',
      })
    ).toBe('done = 2, remaining = 10');
  });

  it('replaces every occurrence (legacy only replaced the first)', () => {
    expect(applyLegendTemplate('{total}/{total}', 1, 8, terms)).toBe('8/8');
  });

  it('supports the built-in {percent} placeholder', () => {
    expect(applyLegendTemplate('Completed: {percent}%', 70, 150, terms)).toBe(
      'Completed: 47%'
    );
    expect(applyLegendTemplate('{percent}%', 0, 0, terms)).toBe('0%');
  });
});

describe('parseBarSource', () => {
  it('splits options on newlines and commas', () => {
    expect(parseBarSource('color: red\nincrement: 5, total: 10')).toEqual({
      color: 'red',
      increment: '5',
      total: '10',
    });
  });

  it('keeps apostrophes in unquoted legends without swallowing options', () => {
    const parsed = parseBarSource(
      "name: Water\nlegend: don't forget\ntotal: 3000\nincrement: 250"
    );
    expect(parsed['legend']).toBe("don't forget");
    expect(parsed['total']).toBe('3000');
    expect(parsed['increment']).toBe('250');
    // Quoted commas still survive (dialectic R3 parser fix).
    expect(parseBarSource('legend: "Water, daily"')['legend']).toBe(
      'Water, daily'
    );
  });

  it('preserves colons inside values (legacy truncated them)', () => {
    expect(parseBarSource('legend: Time 12:30 left')).toEqual({
      legend: 'Time 12:30 left',
    });
  });

  it('strips surrounding quotes from values', () => {
    expect(parseBarSource('legend: "Water: {current_progress}"')).toEqual({
      legend: 'Water: {current_progress}',
    });
  });

  it('skips blank lines and key-less fragments', () => {
    expect(parseBarSource('\n\n   \njusttext\nname: Ok\n,')).toEqual({
      name: 'Ok',
    });
  });
});

describe('sanitizeBarName', () => {
  it('keeps letters, digits, dash and underscore (no silent collisions)', () => {
    expect(sanitizeBarName('Blue Water 2026!')).toBe('BlueWater2026');
    expect(sanitizeBarName('water-1_glass')).toBe('water-1_glass');
    expect(sanitizeBarName('12345')).toBe('12345');
    expect(sanitizeBarName('!!!')).toBe('');
  });
});

describe('resolveBarOptions', () => {
  const settings = createDefaultSettings();
  const fixedId = () => 'abcd1234efgh';

  it('falls back to settings defaults for missing keys', () => {
    const options = resolveBarOptions('name: Bar', settings, fixedId);
    expect(options).toMatchObject({
      color: '#4caf50',
      backgroundColor: '#e0e0e0',
      animation: 'smooth',
      transitionDuration: '0.5s',
      legendFontSize: '0.8em',
      total: 100,
      increment: 10,
      width: '100%',
      height: '30px',
      legend: '',
      initialProgress: 0,
      name: 'Bar',
    });
  });

  it('applies code-block overrides on top of defaults', () => {
    const source = [
      'total: 3000',
      'increment: 50',
      'color: #0055ff',
      'animation: wave',
      'initialProgress: 250',
    ].join('\n');
    const options = resolveBarOptions(source, settings, fixedId);
    expect(options.total).toBe(3000);
    expect(options.increment).toBe(50);
    expect(options.color).toBe('#0055ff');
    expect(options.animation).toBe('wave');
    expect(options.initialProgress).toBe(250);
  });

  it('rejects unknown animation modes instead of writing broken CSS', () => {
    const options = resolveBarOptions('animation: rainbow', settings, fixedId);
    expect(options.animation).toBe('smooth');
  });

  it('sanitizes names and generates a stable fallback when empty', () => {
    expect(resolveBarOptions('name: B4r!', settings, fixedId).name).toBe('B4r');
    // Deterministic: the same unnamed source resolves to the same key
    // on every render (a random suffix lost progress between renders).
    const first = resolveBarOptions('total: 10', settings).name;
    const second = resolveBarOptions('total: 10', settings).name;
    expect(first).toBe(second);
    expect(first).toMatch(/^bar-/);
    expect(first).not.toBe(resolveBarOptions('total: 20', settings).name);
  });

  it('warns on unknown options and invalid numeric values', () => {
    const options = resolveBarOptions(
      'name: Broken\ntotla: 3000\ntotal: 0\nincrement: -5',
      settings
    );
    expect(options.warnings).toContain(
      'unknown option "totla" (did you mean "total"?)'
    );
    expect(options.warnings).toContain('invalid total "0"');
    expect(options.warnings).toContain('invalid increment "-5"');
    // Falls back to safe defaults instead of a dead 0% bar.
    expect(options.total).toBe(settings.total);
    expect(options.increment).toBe(10);
  });

  it('warns on invalid colors and falls back to settings colors', () => {
    const options = resolveBarOptions(
      'name: C\ncolor: notacolor\nbackgroundColor: #12zz45',
      settings
    );
    expect(options.warnings).toContain('invalid color "notacolor"');
    expect(options.warnings).toContain('invalid backgroundColor "#12zz45"');
    expect(options.color).toBe(settings.barColor);
    expect(options.backgroundColor).toBe(settings.backgroundColor);
    // Valid hex / named colors pass untouched. (Functional rgb() with
    // commas cannot survive the legacy comma-splitting parser, so the
    // named-color path is the realistic in-block form.)
    const ok = resolveBarOptions(
      'name: C\ncolor: #00ff00\nbackgroundColor: red',
      settings
    );
    expect(ok.warnings).toEqual([]);
    expect(ok.color).toBe('#00ff00');
  });

  it('warns on invalid dark colors and raw CSS fields with fallbacks', () => {
    const options = resolveBarOptions(
      'name: X\ncolorDark: notacolor\nbackgroundColorDark: "#zzzzzz"\nwidth: banana\nheight: huge\ntransitionDuration: bogus\nlegendFontSize: gigantic',
      settings
    );
    expect(options.warnings).toContain('invalid colorDark "notacolor"');
    expect(options.warnings).toContain('invalid backgroundColorDark "#zzzzzz"');
    expect(options.warnings).toContain('invalid width "banana"');
    expect(options.warnings).toContain('invalid height "huge"');
    expect(options.warnings).toContain('invalid transitionDuration "bogus"');
    expect(options.warnings).toContain('invalid legendFontSize "gigantic"');
    expect(options.colorDark).toBe('');
    expect(options.width).toBe('100%');
    expect(options.height).toBe('30px');
    expect(options.transitionDuration).toBe(settings.transitionDuration);
    expect(options.legendFontSize).toBe(settings.legendFontSize);
  });

  it('warns on a non-numeric initialProgress and falls back to 0', () => {
    const options = resolveBarOptions(
      'name: X\ninitialProgress: soon',
      settings
    );
    expect(options.warnings).toContain('invalid initialProgress "soon"');
    expect(options.initialProgress).toBe(0);
  });

  it('keeps the unnamed fallback stable across cosmetic edits', () => {
    const a = resolveBarOptions(
      'total: 100\nincrement: 10\nlegend: Hi {current_progress}',
      settings
    ).name;
    const recolored = resolveBarOptions(
      'total: 100\nincrement: 10\nlegend: Hi {current_progress}\ncolor: #ff0000\nwidth: 50%',
      settings
    ).name;
    expect(recolored).toBe(a);
  });

  it('produces no warnings for a well-formed block', () => {
    const options = resolveBarOptions(
      'name: Water\ntotal: 3000\nincrement: 50',
      settings
    );
    expect(options.warnings).toEqual([]);
  });

  it('resolves SOTA source/history/pace options with warnings on invalid values', () => {
    const options = resolveBarOptions(
      'name: Sprint\nsource: time\ntimeRange: week\nhistoryView: heatmap\ngraceDays: 2\nstartDate: 2026-01-01\ndeadline: 2026-02-01',
      settings
    );
    expect(options.sourceMode).toBe('time');
    expect(options.timeRange).toBe('week');
    expect(options.historyView).toBe('heatmap');
    expect(options.graceDays).toBe(2);
    expect(options.deadline).toBe('2026-02-01');
    expect(options.warnings).toEqual([]);

    const bad = resolveBarOptions(
      'name: X\nsource: moon\ntimeRange: eon\nhistoryView: sparkle\ngraceDays: -3\ndeadline: soon',
      settings
    );
    expect(bad.sourceMode).toBe('manual');
    expect(bad.timeRange).toBe('day');
    expect(bad.warnings).toContain('invalid source "moon"');
    expect(bad.warnings).toContain('invalid timeRange "eon"');
    expect(bad.warnings).toContain('invalid historyView "sparkle"');
    expect(bad.warnings).toContain('invalid graceDays "-3"');
    expect(bad.warnings).toContain(
      'invalid deadline "soon" (expected YYYY-MM-DD)'
    );
  });

  it('warns when time/custom or property essentials are missing', () => {
    const custom = resolveBarOptions(
      'source: time\ntimeRange: custom',
      settings
    );
    expect(custom.warnings).toContain(
      'timeRange custom needs start and end (YYYY-MM-DD)'
    );
    const prop = resolveBarOptions('source: property', settings);
    expect(prop.warnings).toContain('source property needs a property key');
  });
});

describe('timeFraction', () => {
  it('computes the local day fraction', () => {
    const noon = new Date(2026, 0, 15, 12, 0, 0);
    expect(timeFraction('day', noon)).toBeCloseTo(0.5, 5);
    expect(timeFraction('day', new Date(2026, 0, 15, 0, 0, 0))).toBe(0);
  });

  it('computes week fraction from local Monday', () => {
    // 2026-01-15 is a Thursday; Monday of that week is 2026-01-12.
    const thursdayNoon = new Date(2026, 0, 15, 12, 0, 0);
    expect(timeFraction('week', thursdayNoon)).toBeCloseTo(3.5 / 7, 5);
  });

  it('computes month and year fractions', () => {
    // Jan 15 noon is halfway (to the day) through a 31-day January.
    expect(timeFraction('month', new Date(2026, 0, 15, 12, 0, 0))).toBeCloseTo(
      14.5 / 31,
      5
    );
    const yearFraction = timeFraction('year', new Date(2026, 6, 2, 12, 0, 0));
    expect(yearFraction).toBeGreaterThan(0.49);
    expect(yearFraction).toBeLessThan(0.51);
  });

  it('computes custom window fractions and clamps', () => {
    const mid = new Date(2026, 0, 15, 12, 0, 0);
    expect(timeFraction('custom', mid, '2026-01-15', '2026-01-16')).toBeCloseTo(
      0.5,
      5
    );
    expect(timeFraction('custom', mid, '2026-01-16', '2026-01-15')).toBe(0);
    expect(timeFraction('custom', mid, '', '')).toBe(0);
  });
});

describe('countTasks', () => {
  const note = [
    '# Plan',
    '- [x] Ship it',
    '- [ ] Polish',
    '- [X] Docs',
    'not a task',
    '- plain bullet',
  ].join('\n');

  it('counts done and total checkboxes', () => {
    expect(countTasks(note)).toEqual({ done: 2, total: 3 });
  });

  it('filters by case-insensitive substring', () => {
    expect(countTasks(note, 'ship')).toEqual({ done: 1, total: 1 });
    expect(countTasks(note, 'missing')).toEqual({ done: 0, total: 0 });
  });
});

describe('history, streaks and pace', () => {
  it('records history immutably and caps at 366 days', () => {
    const base: Record<string, number> = { '2026-01-01': 5 };
    const next = recordHistoryValue(base, '2026-01-02', 7);
    expect(base).toEqual({ '2026-01-01': 5 });
    expect(next).toEqual({ '2026-01-01': 5, '2026-01-02': 7 });

    const big: Record<string, number> = {};
    for (let i = 0; i < 400; i++) {
      const d = new Date(2025, 0, 1 + i);
      big[todayISO(d)] = i;
    }
    const capped = recordHistoryValue(big, '2027-01-01', 1);
    expect(Object.keys(capped)).toHaveLength(366);
    expect(capped['2025-01-01']).toBeUndefined();
  });

  it('computes strict streaks ending today or yesterday', () => {
    const history = {
      '2026-01-13': 1,
      '2026-01-14': 2,
      '2026-01-15': 1,
    };
    expect(streakWithGrace(history, '2026-01-15', 0)).toBe(3);
    expect(streakWithGrace(history, '2026-01-16', 0)).toBe(3);
    expect(streakWithGrace(history, '2026-01-18', 0)).toBe(0);
    expect(streakWithGrace({}, '2026-01-15', 2)).toBe(0);
    expect(streakWithGrace(history, '', 0)).toBe(0);
  });

  it('tolerates grace days inside a streak', () => {
    const history = { '2026-01-13': 1, '2026-01-15': 1 };
    expect(streakWithGrace(history, '2026-01-15', 0)).toBe(1);
    expect(streakWithGrace(history, '2026-01-15', 1)).toBe(2);
    expect(streakWithGrace(history, '2026-01-15', 5)).toBe(2);
  });

  it('excludes out-of-life days and applies prospective definitions', () => {
    const history = {
      '2026-01-01': 5,
      '2026-01-02': 5,
      '2026-01-03': 5,
      '2026-01-04': 5,
    };
    // Life starts Jan 3: only Jan 3-4 can count.
    expect(
      streakWithGrace(history, '2026-01-04', 0, 1, false, undefined, [], {
        from: '2026-01-03',
        to: '',
      })
    ).toBe(2);
    // Prospective invert flip on Jan 4: value 5 of total 100 counts as
    // active only while inverted (5 < 100); days before use daily rule.
    const withDefs = streakWithGrace(
      history,
      '2026-01-04',
      0,
      1,
      false,
      100,
      [],
      undefined,
      { '2026-01-04': { total: 100, invert: true } }
    );
    expect(withDefs).toBe(4);
  });

  it('derives pace fractions and labels', () => {
    const mid = new Date(2026, 0, 15, 0, 0, 0);
    expect(paceFraction('2026-01-01', '2026-01-31', mid)).toBeCloseTo(
      14 / 30,
      5
    );
    expect(paceFraction('bad', '2026-01-31', mid)).toBeNull();
    expect(paceLabel(0.8, 0.5)).toBe('ahead by 30%');
    expect(paceLabel(0.2, 0.5)).toBe('behind by 30%');
    expect(paceLabel(0.5, 0.5)).toBe('on pace');
    expect(paceLabel(0.5, null)).toBe('');
  });
});

describe('parseBarGroup and buildBarBlock', () => {
  const settings = createDefaultSettings();

  it('parses a titled group, sorts by initial percent on request', () => {
    const group = parseBarGroup(
      [
        'title: Sprint',
        'sort: desc',
        '---',
        'name: Low\ntotal: 100\ninitialProgress: 10',
        '---',
        'name: High\ntotal: 100\ninitialProgress: 80',
      ].join('\n'),
      settings
    );
    expect(group.title).toBe('Sprint');
    expect(group.sort).toBe('desc');
    expect(group.bars.map((b) => b.name)).toEqual(['High', 'Low']);
  });

  it('keeps a bar sharing the title segment as first bar', () => {
    const group = parseBarGroup(
      'title: Mixed\nname: First\ntotal: 5\n---\nname: Second\ntotal: 5',
      settings
    );
    expect(group.title).toBe('Mixed');
    expect(group.bars.map((b) => b.name)).toEqual(['First', 'Second']);
  });

  it('treats a first segment without group keys as a bar', () => {
    const group = parseBarGroup(
      'name: Solo\ntotal: 5\n---\nname: Duo\ntotal: 5',
      settings
    );
    expect(group.title).toBe('');
    expect(group.bars.map((b) => b.name)).toEqual(['Solo', 'Duo']);
  });

  it('derives week keys, trends, ETAs, daily needs, maps and sentences', () => {
    // 2026-01-15 is a Thursday; its Monday is 2026-01-12.
    expect(weekKeyOf('2026-01-15')).toBe('2026-01-12');
    expect(weekKeyOf('2026-01-12')).toBe('2026-01-12');

    const history: Record<string, number> = {};
    for (let i = 13; i >= 0; i--) {
      const d = new Date(2026, 0, 15);
      d.setDate(d.getDate() - i);
      history[todayISO(d)] = 50 - i;
    }
    expect(trendDelta(history, '2026-01-15', 7, 100)).toBeGreaterThan(0);
    const eta = projectedEtaDate(history, '2026-01-15', 50, 100);
    expect(eta > '2026-01-15').toBe(true);
    expect(dailyNeeded(50, 100, '2026-01-31', '2026-01-15')).toBe('4');
    expect(dailyNeeded(50, 100, '2026-01-15', '2026-01-15')).toBe('');

    expect(parseValueMap('low=1,ok=2,great=3,nope,bad=x').get('ok')).toBe(2);
    expect(parseSentenceLog('Water +250')).toEqual({
      name: 'Water',
      kind: 'add',
      amount: 250,
    });
    expect(parseSentenceLog('Water = 500')?.kind).toBe('set');
    expect(parseSentenceLog('Water done')?.kind).toBe('done');
    expect(parseSentenceLog('hello there')).toBeNull();
    expect(countTasks('- [>] Forward\n- [ ] Todo', '', '>')).toEqual({
      done: 1,
      total: 2,
    });
  });

  it('builds a structurally valid minimal PDF', () => {
    const pdf = buildPdf(['Progress History Export', 'Water | today 350']);
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf).toContain('Water | today 350');
    expect(pdf).toContain('/Type /Catalog');
    expect(pdf).toContain('xref');
    // Escaping: parentheses and non-ASCII cannot break the stream.
    const tricky = buildPdf(['a (b) \\ café']);
    expect(tricky).toContain('a \\(b\\) \\\\ caf?');
  });

  it('parses vacation ranges and treats them as streak-neutral', () => {
    const ranges = parseVacationRanges(
      '2026-01-10:2026-01-12, bogus, 2026-02-01:2026-02-02'
    );
    expect(ranges).toEqual([
      { start: '2026-01-10', end: '2026-01-12' },
      { start: '2026-02-01', end: '2026-02-02' },
    ]);
    const history = { '2026-01-09': 1, '2026-01-13': 1 };
    // Without vacations the gap breaks the streak at 1 (today only);
    // with the vacation window covering the gap it counts both days.
    expect(streakWithGrace(history, '2026-01-13', 0)).toBe(1);
    expect(
      streakWithGrace(history, '2026-01-13', 0, 1, false, undefined, ranges)
    ).toBe(2);
  });

  it('anchors weekly trend windows on Mondays', () => {
    const history: Record<string, number> = {};
    for (let w = 13; w >= 0; w--) {
      const d = new Date(2026, 0, 12);
      d.setDate(d.getDate() - w * 7);
      history[todayISO(d)] = 50 - w;
    }
    // Anchored Tuesday with daily stepping mostly misses Monday keys
    // (small residual delta); anchored Monday with weekly stepping
    // reads the true weekly trend.
    const dailyAnchored = trendDelta(history, '2026-01-13', 7, 100, 1);
    const weeklyAnchored = trendDelta(history, '2026-01-12', 7, 100, 7);
    expect(weeklyAnchored).toBeGreaterThan(0);
    expect(dailyAnchored).toBeLessThan(weeklyAnchored);
  });

  it('builds a complete fenced block with optional lines', () => {
    const block = buildBarBlock({
      name: 'Water',
      total: 3000,
      increment: 250,
      legend: '{current_progress}/{total}',
      color: '#0055ff',
      animation: 'wave',
    });
    expect(block).toContain('```progress-bar\nname: Water');
    expect(block).toContain('total: 3000');
    expect(block).toContain('animation: wave');
    expect(block.endsWith('```\n')).toBe(true);
  });
});

describe('sumPropertyAcrossTag', () => {
  const candidates = [
    { tags: ['#Books'], values: { pages: 10 } },
    { tags: ['books'], values: { pages: 'many' } },
    { tags: ['other'], values: { pages: 5 } },
    { tags: ['#books'], values: { other: 7 } },
  ];

  it('sums numeric values across notes carrying the tag', () => {
    expect(sumPropertyAcrossTag(candidates, '#books', 'pages')).toBe(10);
  });

  it('matches tags case-insensitively, with or without #', () => {
    expect(sumPropertyAcrossTag(candidates, 'BOOKS', 'pages')).toBe(10);
  });

  it('returns 0 for an empty tag or property', () => {
    expect(sumPropertyAcrossTag(candidates, '', 'pages')).toBe(0);
    expect(sumPropertyAcrossTag(candidates, '#books', '')).toBe(0);
  });

  it('parses numeric strings like the property branch (R8)', () => {
    const stringy = [
      { tags: ['#books'], values: { pages: '10' } },
      { tags: ['#books'], values: { pages: 'many' } },
    ];
    expect(sumPropertyAcrossTag(stringy, '#books', 'pages')).toBe(10);
  });
});

describe('statusRules validation (R8 D4)', () => {
  it('accepts rule sets with at least one percent:label entry', () => {
    expect(hasValidStatusRule('100:Done')).toBe(true);
    expect(hasValidStatusRule('10:Started,50:Done')).toBe(true);
    expect(hasValidStatusRule('garbage')).toBe(false);
    expect(hasValidStatusRule('')).toBe(false);
    // R9: unreachable thresholds and blank labels are not valid rules.
    expect(hasValidStatusRule('150:Done')).toBe(false);
    expect(hasValidStatusRule('100:   ')).toBe(false);
    expect(hasValidStatusRule('0:Todo,150:Done')).toBe(true);
  });

  it('warns at parse time when statusRules has no valid entry', () => {
    const settings = createDefaultSettings();
    const options = resolveBarOptions(
      'name: B\nstatusRules: garbage',
      settings
    );
    expect(options.warnings.join(' ')).toContain('invalid statusRules');
  });

  it('never selects a blank label in mixed sets (R10)', () => {
    expect(statusForPercent(100, '50:Started,100:   ')).toBe('Started');
    expect(statusForPercent(100, '100:   ,50:Half')).toBe('Half');
    expect(statusForPercent(60, '50:  ,0:Todo')).toBe('Todo');
    expect(statusForPercent(100, '100:   ')).toBe('');
  });

  it('warns at parse time for unreachable >100 thresholds (R9)', () => {
    const settings = createDefaultSettings();
    const options = resolveBarOptions(
      'name: B\nstatusRules: 150:Done',
      settings
    );
    expect(options.warnings.join(' ')).toContain('invalid statusRules');
  });
});
