/**
 * Integration-style tests for the ProgressBar component.
 * The `obsidian` import is aliased to a local runtime stub (see
 * vitest.config.mts), whose MarkdownRenderChild wires registerDomEvent to
 * real DOM listeners - so genuine click/contextmenu events can be dispatched
 * in happy-dom.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSettings } from './types';
import { ProgressBar, type ProgressBarHost } from './progress-bar';
import { ProgressMemoryStore, type MinimalDataAdapter } from './memory';
import { todayISO } from './utils';

interface FakeAdapter extends MinimalDataAdapter {
  content: string | undefined;
}

/** Host stub backed by an in-memory adapter (no real filesystem). */
function createHost(options?: {
  enableResetOnRightClick?: boolean;
  content?: string;
  propertyValue?: unknown;
  withApp?: boolean;
}): {
  host: ProgressBarHost;
  adapter: FakeAdapter;
} {
  const adapter: FakeAdapter = {
    content: undefined,
    exists: () => Promise.resolve(adapter.content !== undefined),
    read: () => Promise.resolve(adapter.content ?? ''),
    write: (_path: string, data: string) => {
      adapter.content = data;
      return Promise.resolve();
    },
  };
  const settings = {
    ...createDefaultSettings(),
    enableResetOnRightClick: options?.enableResetOnRightClick ?? true,
  };
  const host: ProgressBarHost = {
    settings,
    memory: new ProgressMemoryStore(adapter, ''),
    readNoteContent: () => Promise.resolve(options?.content ?? ''),
    getPropertyValue: () => Promise.resolve(options?.propertyValue),
  };
  if (options?.withApp) {
    host.app = {} as NonNullable<ProgressBarHost['app']>;
  }
  return { host, adapter };
}

/** Build a bar attached to the document and run its async initialization. */
async function mount(
  source: string,
  host: ProgressBarHost,
  notePath = 'notes/today.md'
): Promise<{ containerEl: HTMLElement; bar: ProgressBar }> {
  const containerEl = document.createElement('div');
  document.body.appendChild(containerEl);
  const bar = new ProgressBar(host, source, notePath, containerEl);
  bar.onload();
  await bar.whenReady();
  return { containerEl, bar };
}

/** The fill is the first grandchild (container > track > fill). */
function queryFill(containerEl: HTMLElement): {
  trackEl: HTMLElement;
  fillEl: HTMLElement;
} {
  const fillEl = containerEl.querySelector<HTMLElement>(':scope > div > div');
  const trackEl = fillEl?.parentElement;
  if (!fillEl || !trackEl) {
    throw new Error('Progress bar markup was not rendered');
  }
  return { trackEl, fillEl };
}

/** Flush pending memory writes (microtasks + timers). */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('ProgressBar', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a track and a fill starting at zero', async () => {
    const { host } = createHost();
    const { containerEl } = await mount('', host);

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('0%');
    expect(fillEl.style.backgroundColor).toBe('#4caf50');

    const { trackEl } = queryFill(containerEl);
    expect(trackEl.style.backgroundColor).toBe('#e0e0e0');
    expect(trackEl.style.cursor).toBe('pointer');
  });

  it('uses initialProgress before any saved value exists', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'total: 200\ninitialProgress: 50',
      host
    );

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('25%'); // 50 / 200
  });

  it('left click increments and persists with today date', async () => {
    const { host, adapter } = createHost();
    const { containerEl } = await mount(
      'name: Water\ntotal: 3000\nincrement: 50',
      host
    );
    const { trackEl } = queryFill(containerEl);

    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('1.67%'); // 50 / 3000, rounded to 2 decimals

    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { date: string; progress: number }
    >;
    expect(saved['notes/today.md-Water']).toEqual({
      date: todayISO(),
      progress: 50,
      history: { [todayISO()]: 50 },
      graceDays: 0,
      total: 3000,
      cadence: 'daily',
      invert: false,
      sourceMode: 'manual',
      name: 'Water',
      initial: 0,
      minimum: false,
      definitions: {
        [todayISO()]: { total: 3000, cadence: 'daily', invert: false },
      },
    });
  });

  it('stays at the total when clicking a full bar (no silent wrap)', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Full\ntotal: 100\ninitialProgress: 100',
      host
    );
    const { trackEl } = queryFill(containerEl);

    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('100%');
  });

  it('exposes slider semantics and is keyboard-operable', async () => {
    const { host, adapter } = createHost();
    const { containerEl } = await mount(
      'name: Keys\ntotal: 100\nincrement: 10\ninitialProgress: 20',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);

    expect(trackEl.tabIndex).toBe(0);
    expect(trackEl.getAttribute('role')).toBe('slider');
    expect(trackEl.getAttribute('aria-valuemin')).toBe('0');
    expect(trackEl.getAttribute('aria-valuemax')).toBe('100');
    expect(trackEl.getAttribute('aria-valuenow')).toBe('20');

    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await flush();
    expect(fillEl.style.width).toBe('30%');
    expect(trackEl.getAttribute('aria-valuenow')).toBe('30');

    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    await flush();
    expect(fillEl.style.width).toBe('20%');

    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    await flush();
    expect(fillEl.style.width).toBe('100%');

    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    await flush();
    expect(fillEl.style.width).toBe('0%');
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { progress: number }
    >;
    expect(saved['notes/today.md-Keys']?.progress).toBe(0);
  });

  it('moves focus to Undo on keyboard reset (Home), never on pointer reset path', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: FocusUndo\ntotal: 100\ninitialProgress: 30',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    await flush();
    const undo = document.querySelector<HTMLElement>('.notice button');
    expect(undo).not.toBeNull();
    expect(document.activeElement).toBe(undo);
  });

  it('exposes the rendered legend as aria-label (never the raw template)', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Named\ntotal: 100\ninitialProgress: 25\nlegend: Done {current_progress}/{total}',
      host
    );
    const { trackEl } = queryFill(containerEl);
    expect(trackEl.getAttribute('aria-label')).toBe('Done 25/100');
  });

  it('resets on long-press (touch) and swallows the trailing click', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Touchy\ntotal: 100\ninitialProgress: 40',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);

    trackEl.dispatchEvent(new MouseEvent('pointerdown'));
    await new Promise<void>((resolve) => setTimeout(resolve, 700));
    trackEl.dispatchEvent(new MouseEvent('pointerup'));
    await flush();
    expect(fillEl.style.width).toBe('0%');

    // The click generated by releasing the long-press must not increment.
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    expect(fillEl.style.width).toBe('0%');
    // Undo affordance present.
    expect(document.querySelector('.notice button')?.textContent).toBe('Undo');
  });

  it('shows an inline warning for malformed source instead of failing silently', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Broken\ntotla: 3000\ntotal: 0',
      host
    );
    const warning = containerEl.querySelector('.progress-bar-warning');
    expect(warning?.textContent).toContain('unknown option "totla"');
    expect(warning?.textContent).toContain('invalid total "0"');
  });

  it('right click resets when enabled in settings', async () => {
    const { host, adapter } = createHost();
    const { containerEl } = await mount(
      'name: Resettable\ninitialProgress: 40',
      host
    );
    const { trackEl } = queryFill(containerEl);

    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('0%');

    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { progress: number }
    >;
    expect(saved['notes/today.md-Resettable']?.progress).toBe(0);
  });

  it('ignores right click reset when disabled in settings', async () => {
    const { host } = createHost({ enableResetOnRightClick: false });
    const { containerEl } = await mount(
      'name: Locked\ninitialProgress: 40',
      host
    );
    const { trackEl } = queryFill(containerEl);

    const event = new MouseEvent('contextmenu');
    const preventSpy = vi.spyOn(event, 'preventDefault');
    trackEl.dispatchEvent(event);

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('40%');
    expect(preventSpy).not.toHaveBeenCalled();
  });

  it('renders a legend with placeholders substituted', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Legend\nlegend: "Water: {current_progress}ml/{total}ml"\ntotal: 1000\ninitialProgress: 250',
      host
    );

    const legendEl = Array.from(containerEl.children).at(-1);
    if (!legendEl) {
      throw new Error('Legend element was not rendered');
    }
    expect((legendEl as HTMLElement).innerText).toBe('Water: 250ml/1000ml');
  });

  it('applies wave background image without crashing (legacy ReferenceError)', async () => {
    const { host } = createHost();
    const { containerEl } = await mount('name: Wavy\nanimation: wave', host);

    const { fillEl } = queryFill(containerEl);
    // esbuild embeds the SVG as a data URL in production bundles, while the
    // Vitest pipeline resolves it to an asset path - both are valid here.
    expect(fillEl.style.backgroundImage).toMatch(
      /data:image\/svg\+xml|wave\.svg/
    );
    expect(fillEl.style.transition).toContain('ease-in-out');
  });

  it('reuses today persisted progress instead of initialProgress', async () => {
    const { host, adapter } = createHost();
    // Simulate a save from earlier today.
    adapter.content = JSON.stringify({
      'notes/today.md-Remembered': {
        date: todayISO(),
        progress: 7,
      },
    });

    const { containerEl } = await mount(
      'name: Remembered\ntotal: 100\ninitialProgress: 90',
      host
    );

    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('7%'); // saved value wins over initialProgress
  });

  it('derives progress from note checkboxes (source: tasks, read-only)', async () => {
    const { host } = createHost({
      content: '- [x] Ship it\n- [ ] Ship more\n- [x] Other',
    });
    const { containerEl } = await mount(
      'name: Tasks\nsource: tasks\ntaskFilter: Ship\nlegend: {current_progress}/{total}',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('50%');
    expect(trackEl.getAttribute('aria-readonly')).toBe('true');
    expect(trackEl.getAttribute('aria-valuemax')).toBe('2');
    const legendEl = Array.from(containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toBe('1/2');

    // Read-only: clicks never mutate a derived bar.
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    expect(fillEl.style.width).toBe('50%');
  });

  it('derives progress from a frontmatter property (source: property)', async () => {
    const { host } = createHost({ propertyValue: 42 });
    const { containerEl } = await mount(
      'name: Prop\nsource: property\nproperty: progress\ntotal: 100\nlegend: {current_progress}/{total}',
      host
    );
    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('42%');
  });

  it('warns inline when the property source is missing', async () => {
    const { host } = createHost({ propertyValue: undefined });
    const { containerEl } = await mount(
      'name: Prop\nsource: property\nproperty: nope\ntotal: 100',
      host
    );
    expect(
      containerEl.querySelector('.progress-bar-warning')?.textContent
    ).toContain('property "nope" is missing or not numeric');
  });

  it('derives progress from elapsed time (source: time, custom window)', async () => {
    const { host } = createHost();
    const yesterday = todayISO(new Date(Date.now() - 86400000));
    const tomorrow = todayISO(new Date(Date.now() + 86400000));
    const { containerEl } = await mount(
      `name: Window\nsource: time\ntimeRange: custom\nstart: ${yesterday}\nend: ${tomorrow}\ntotal: 100`,
      host
    );
    const { fillEl } = queryFill(containerEl);
    const width = Number.parseFloat(fillEl.style.width);
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThan(100);
  });

  it('renders a pace marker and {pace}/{streak} legend terms', async () => {
    const { host, adapter } = createHost();
    const today = todayISO();
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = todayISO(yesterdayDate);
    adapter.content = JSON.stringify({
      'notes/today.md-Paced': {
        date: today,
        progress: 80,
        history: { [yesterday]: 5, [today]: 80 },
      },
    });
    const { containerEl } = await mount(
      'name: Paced\ntotal: 100\nstartDate: 2020-01-01\ndeadline: 2099-01-01\nlegend: "{pace} · streak {streak}"',
      host
    );
    expect(containerEl.querySelector('[data-pace-marker]')).not.toBeNull();
    const legendEl = Array.from(containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toContain('streak 2');
    expect(legendEl.innerText).not.toContain('{pace}');
  });

  it('renders heatmap (84 cells) and chart (14 cells) history views', async () => {
    const { host } = createHost();
    const heat = await mount(
      'name: Heat\nhistoryView: heatmap\ninitialProgress: 10',
      host
    );
    expect(
      heat.containerEl.querySelectorAll('[data-history-cell]')
    ).toHaveLength(84);

    const { host: host2 } = createHost();
    const chart = await mount(
      'name: Chart\nhistoryView: chart\ninitialProgress: 10',
      host2
    );
    expect(
      chart.containerEl.querySelectorAll('[data-history-cell]')
    ).toHaveLength(14);
  });

  it('backfills a past day through the gear modal and persists it', async () => {
    const { host, adapter } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: Fill\ntotal: 100\nhistoryView: chart',
      host
    );
    // History cells are display-only now; the gear is the backfill path.
    const gear = containerEl.querySelector<HTMLElement>('[data-gear-button]');
    expect(gear).not.toBeNull();
    gear?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();

    const dateInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Date"]'
    );
    expect(dateInput).not.toBeNull();
    if (dateInput) dateInput.value = '2020-01-01';
    const numberInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Progress value for this day"]'
    );
    expect(numberInput).not.toBeNull();
    if (numberInput) numberInput.value = '77';
    const saveButton = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Save'
    ) as HTMLElement | undefined;
    expect(saveButton).not.toBeUndefined();
    saveButton?.dispatchEvent(new MouseEvent('click'));
    await flush();

    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { history?: Record<string, number> }
    >;
    expect(saved['notes/today.md-Fill']?.history?.['2020-01-01']).toBe(77);
  });

  it('drops transitions and the wave flourish under reduced motion', async () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
      onchange: null,
    });
    try {
      const { host } = createHost();
      const { containerEl } = await mount(
        'name: Calm\nanimation: wave\ntotal: 100\nincrement: 10\ninitialProgress: 40',
        host
      );
      const { trackEl, fillEl } = queryFill(containerEl);
      expect(fillEl.style.transition).toBe('none');
      trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
      await flush();
      expect(fillEl.style.width).toBe('50%');
      expect(fillEl.style.animation).toBe('');
    } finally {
      window.matchMedia = original;
    }
  });

  it('steps with Enter/Space and clamps ArrowLeft at zero', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Keys2\ntotal: 100\nincrement: 10\ninitialProgress: 20',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(fillEl.style.width).toBe('30%');
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    await flush();
    expect(fillEl.style.width).toBe('40%');
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    await flush();
    expect(fillEl.style.width).toBe('0%');
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    await flush();
    expect(fillEl.style.width).toBe('0%');
  });

  it('ignores Home reset when the reset toggle is off', async () => {
    const { host } = createHost({ enableResetOnRightClick: false });
    const { containerEl } = await mount(
      'name: Locked2\ntotal: 100\ninitialProgress: 40',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    await flush();
    expect(fillEl.style.width).toBe('40%');
  });

  it('cancels a long-press released early (no reset)', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Quick\ntotal: 100\ninitialProgress: 40',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('pointerdown'));
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    trackEl.dispatchEvent(new MouseEvent('pointerup'));
    await new Promise<void>((resolve) => setTimeout(resolve, 650));
    await flush();
    expect(fillEl.style.width).toBe('40%');
  });

  it('shows no notice when resetting an already-zero bar', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Zero\ntotal: 100\ninitialProgress: 0',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();
    expect(document.querySelector('.notice')).toBeNull();
  });

  it('restores the previous value when Undo is clicked', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: UndoMe\ntotal: 100\ninitialProgress: 40',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();
    expect(fillEl.style.width).toBe('0%');
    const undo = document.querySelector<HTMLElement>('.notice button');
    expect(undo).not.toBeNull();
    undo?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(fillEl.style.width).toBe('40%');
  });

  it('logs (does not throw) when persistence fails', async () => {
    const { host, adapter } = createHost();
    adapter.write = () => Promise.reject(new Error('disk full'));
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const { containerEl } = await mount(
        'name: Fragile\ntotal: 100\nincrement: 10',
        host
      );
      const { trackEl, fillEl } = queryFill(containerEl);
      trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
      await flush();
      await flush();
      expect(fillEl.style.width).toBe('10%');
      // The store logs write failures itself (component catch is the
      // second line of defence for load-side failures).
      expect(errorSpy).toHaveBeenCalledWith(
        '[progress-bar-plugin] Failed to write progressBarMemory.json:',
        expect.any(Error)
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('updates today progress when backfilling today via gear', async () => {
    const { host, adapter } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: TodayFill\ntotal: 100\nhistoryView: chart\ninitialProgress: 10',
      host
    );
    const gear = containerEl.querySelector<HTMLElement>('[data-gear-button]');
    gear?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    const numberInput = document.querySelector<HTMLInputElement>(
      'input[aria-label="Progress value for this day"]'
    );
    expect(numberInput).not.toBeNull();
    if (numberInput) numberInput.value = '66';
    const saveButton = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Save'
    ) as HTMLElement | undefined;
    saveButton?.dispatchEvent(new MouseEvent('click'));
    await flush();
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { progress: number }
    >;
    expect(saved['notes/today.md-TodayFill']?.progress).toBe(66);
  });

  it('ignores reset gestures on derived bars (no false reset notice)', async () => {
    const { host } = createHost({ propertyValue: 42 });
    const { containerEl } = await mount(
      'name: Derived\nsource: property\nproperty: progress\ntotal: 100\ninitialProgress: 42',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();
    expect(fillEl.style.width).toBe('42%');
    expect(document.querySelector('.notice')).toBeNull();
    expect(document.activeElement).not.toBe(
      document.querySelector('.notice button')
    );
  });

  it('refreshes the history chart cell for today after a click', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Live\ntotal: 100\nincrement: 10\ninitialProgress: 20\nhistoryView: chart',
      host
    );
    const { trackEl } = queryFill(containerEl);
    const todayCell = (): HTMLElement => {
      const cells = containerEl.querySelectorAll<HTMLElement>(
        '[data-history-cell]'
      );
      return cells[cells.length - 1] as HTMLElement;
    };
    expect(todayCell().style.height).toBe('20%');
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    expect(todayCell().style.height).toBe('30%');
  });

  it('inverts display and clicks for at-most goals (invert: true)', async () => {
    const { host } = createHost();
    const { containerEl } = await mount(
      'name: Limit\ntotal: 100\ninvert: true\ninitialProgress: 80\nincrement: 10\nlegend: {percent}%',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('20%'); // 80 remaining of 100 = 20% done
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    expect(fillEl.style.width).toBe('30%'); // value 70 → 30% done
    const legendEl = Array.from(containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toBe('30%');
  });

  it('keys weekly cadence persistence by Monday', async () => {
    const { host, adapter } = createHost();
    const { containerEl } = await mount(
      'name: Weekly\ncadence: weekly\ntotal: 100\nincrement: 10',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { date: string; cadence?: string }
    >;
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    expect(saved['notes/today.md-Weekly']?.date).toBe(todayISO(monday));
    expect(saved['notes/today.md-Weekly']?.cadence).toBe('weekly');
  });

  it('weekly bars accumulate across clicks and reloads within the week', async () => {
    const { host } = createHost();
    const first = await mount(
      'name: WeeklyReload\ncadence: weekly\ntotal: 100\nincrement: 10',
      host,
      'notes/weekly-reload.md'
    );
    const firstTrack = queryFill(first.containerEl).trackEl;
    firstTrack.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    firstTrack.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();

    const second = await mount(
      'name: WeeklyReload\ncadence: weekly\ntotal: 100\nincrement: 10',
      host,
      'notes/weekly-reload.md'
    );
    const { fillEl } = queryFill(second.containerEl);
    expect(fillEl.style.width).toBe('20%');
  });

  it('renders history cells as display-only divs with a gear path', async () => {
    const { host } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: Cells\ntotal: 100\nhistoryView: heatmap',
      host
    );
    const cell = containerEl.querySelector('[data-history-cell]');
    expect(cell?.tagName).toBe('DIV');
    expect(containerEl.querySelector('[data-gear-button]')).not.toBeNull();
  });

  it('scrubs the value by dragging across the track', async () => {
    const { host, adapter } = createHost();
    const { containerEl } = await mount(
      'name: Drag\ntotal: 100\ninitialProgress: 10',
      host
    );
    const { trackEl, fillEl } = queryFill(containerEl);
    trackEl.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 100,
        bottom: 30,
        width: 100,
        height: 30,
        toJSON: () => ({}),
      }) as DOMRect;
    const down = new MouseEvent('pointerdown', { clientX: 10, bubbles: true });
    trackEl.dispatchEvent(down);
    const move = new MouseEvent('pointermove', { clientX: 60, bubbles: true });
    Object.defineProperty(move, 'buttons', { value: 1 });
    trackEl.dispatchEvent(move);
    await flush();
    expect(fillEl.style.width).toBe('60%');
    // Trailing click is eaten after a drag.
    trackEl.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    expect(fillEl.style.width).toBe('60%');
    // The debounced drag persist lands the final scrubbed value.
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    await flush();
    expect(fillEl.style.width).toBe('60%');
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { progress: number }
    >;
    expect(saved['notes/today.md-Drag']?.progress).toBe(60);
  });

  it('renders {perfect} when every bar in the note is complete', async () => {
    const { host } = createHost();
    const a = await mount(
      'name: PA\ntotal: 100\ninitialProgress: 100\nlegend: "{perfect}"',
      host,
      'notes/perfect-day.md'
    );
    await mount(
      'name: PB\ntotal: 100\ninitialProgress: 100',
      host,
      'notes/perfect-day.md'
    );
    const { trackEl } = queryFill(a.containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    const legendEl = Array.from(a.containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toBe('perfect day');
  });

  it('reads derived sources from targetNote (cross-note)', async () => {
    let seenPath = '';
    const { host } = createHost();
    host.readNoteContent = (path: string) => {
      seenPath = path;
      return Promise.resolve('- [x] Done thing');
    };
    const { containerEl } = await mount(
      'name: Cross\nsource: tasks\ntargetNote: Other.md\nlegend: {current_progress}/{total}',
      host
    );
    expect(seenPath).toBe('Other.md');
    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('100%');
  });

  it('writes back manual changes to frontmatter when writeTo is set', async () => {
    const writeBack = vi.fn(() => Promise.resolve());
    const { host } = createHost();
    host.writePropertyValue = writeBack;
    const { containerEl } = await mount(
      'name: Mirror\ntotal: 100\nincrement: 5\nwriteTo: energy',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    await flush();
    expect(writeBack).toHaveBeenCalledWith('notes/today.md', 'energy', 5);
  });

  it('renders rollup bars from the host tag sum (R7 A1)', async () => {
    const { host } = createHost();
    host.sumPropertyAcrossTag = vi.fn(() => Promise.resolve(40));
    const { containerEl } = await mount(
      'name: Roll\nsource: rollup\ntagFilter: #books\nproperty: pages\ntotal: 100',
      host
    );
    expect(host.sumPropertyAcrossTag).toHaveBeenCalledWith('#books', 'pages');
    const { fillEl } = queryFill(containerEl);
    expect(fillEl.style.width).toBe('40%');
  });

  it('does not re-clamp derived table values to the declared total on first render (R7 A2)', async () => {
    const table = [
      '| task | done | total |',
      '|---|---|---|',
      '| Reading | 250 | 300 |',
      '',
    ].join('\n');
    const { host } = createHost({ content: table });
    const { containerEl } = await mount(
      'name: Tally\nsource: table\ntableRowKey: Reading\ntotal: 100',
      host
    );
    const { fillEl } = queryFill(containerEl);
    expect(Number.parseFloat(fillEl.style.width)).toBeCloseTo(83.33, 1);
  });

  it('never persists a derived refresh that resolves after unload (R7 A3)', async () => {
    const { host, adapter } = createHost();
    let calls = 0;
    let resolveSecond: (value: unknown) => void = () => undefined;
    host.getPropertyValue = () => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve(10);
      }
      return new Promise<unknown>((resolve) => {
        resolveSecond = resolve;
      });
    };
    const { bar } = await mount(
      'name: Zombie\nsource: property\nproperty: level\ntotal: 100',
      host
    );
    await flush();
    const refreshing = bar.refreshDerived();
    bar.onunload();
    resolveSecond(90);
    await refreshing;
    await flush();
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { history?: Record<string, number> }
    >;
    const entry = saved['notes/today.md-Zombie'];
    expect(Object.values(entry?.history ?? {})).not.toContain(90);
  });

  it('clears the status property below the lowest threshold (R7 A4)', async () => {
    const writeBack = vi.fn(() => Promise.resolve());
    const { host } = createHost();
    host.writePropertyValue = writeBack;
    const { containerEl } = await mount(
      'name: Mood\ntotal: 100\ninitialProgress: 95\nincrement: 5\nstatusTo: mood\nstatusRules: 100:Finished',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    await flush();
    expect(writeBack).toHaveBeenCalledWith(
      'notes/today.md',
      'mood',
      'Finished'
    );
    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();
    await flush();
    expect(writeBack).toHaveBeenCalledWith('notes/today.md', 'mood', '');
  });

  it('refreshes rollup bars when any note changes (R8 D1)', async () => {
    const { host } = createHost();
    let sum = 40;
    host.sumPropertyAcrossTag = vi.fn(() => Promise.resolve(sum));
    const { containerEl } = await mount(
      'name: Live\nsource: rollup\ntagFilter: #books\nproperty: pages\ntotal: 100',
      host,
      'notes/dash.md'
    );
    expect(queryFill(containerEl).fillEl.style.width).toBe('40%');
    sum = 55;
    ProgressBar.refreshDerivedFor('notes/some-book.md');
    await flush();
    await flush();
    expect(queryFill(containerEl).fillEl.style.width).toBe('55%');
  });

  it('keeps the freshest refresh when derived reads complete out of order (R8 D2)', async () => {
    const { host, adapter } = createHost();
    const fresh = '- [x] a\n- [x] b\n- [x] c\n- [ ] d';
    const stale = '- [x] a\n- [ ] b';
    let calls = 0;
    let resolveStale: (content: string) => void = () => undefined;
    host.readNoteContent = () => {
      calls += 1;
      if (calls === 2) {
        return new Promise<string>((resolve) => {
          resolveStale = resolve;
        });
      }
      return Promise.resolve(fresh);
    };
    const { containerEl, bar } = await mount('name: Race\nsource: tasks', host);
    const staleRefresh = bar.refreshDerived();
    const freshRefresh = bar.refreshDerived();
    await freshRefresh;
    resolveStale(stale);
    await staleRefresh;
    await flush();
    expect(queryFill(containerEl).fillEl.style.width).toBe('75%');
    const saved = JSON.parse(adapter.content ?? '{}') as Record<
      string,
      { history?: Record<string, number> }
    >;
    expect(saved['notes/today.md-Race']?.history?.[todayISO()]).toBe(3);
  });

  it('does not resurrect an unloaded bar through a modal save (R8 T5)', async () => {
    const { host } = createHost();
    const { bar } = await mount(
      'name: Ghost\ntotal: 100\nincrement: 5',
      host,
      'notes/ghost.md'
    );
    bar.onunload();
    const modalPath = bar as unknown as {
      saveDatedValue(d: string, v: number, p: boolean): void;
    };
    modalPath.saveDatedValue(todayISO(), 42, false);
    await flush();
    await flush();
    const registry = (
      ProgressBar as unknown as {
        registry: Map<string, Map<number, unknown>>;
      }
    ).registry;
    expect(registry.get('notes/ghost.md')?.size ?? 0).toBe(0);
  });

  it('never writes the status property for unparsable statusRules (R8 D4)', async () => {
    const writeBack = vi.fn(
      (_path: string, _key: string, _value: number | string) =>
        Promise.resolve()
    );
    const { host } = createHost();
    host.writePropertyValue = writeBack;
    const { containerEl } = await mount(
      'name: Garbage\ntotal: 100\nincrement: 5\nstatusTo: mood\nstatusRules: garbage',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    await flush();
    expect(
      writeBack.mock.calls.filter((call) => call[1] === 'mood')
    ).toHaveLength(0);
  });

  it('never writes the status property for >100 thresholds (R9)', async () => {
    const writeBack = vi.fn(
      (_path: string, _key: string, _value: number | string) =>
        Promise.resolve()
    );
    const { host } = createHost();
    host.writePropertyValue = writeBack;
    const { containerEl } = await mount(
      'name: Far\ntotal: 100\nincrement: 5\nstatusTo: mood\nstatusRules: 150:Done',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    await flush();
    expect(
      writeBack.mock.calls.filter((call) => call[1] === 'mood')
    ).toHaveLength(0);
  });

  it('does not let a stale refresh shrink the denominator (R9 F1)', async () => {
    const { host } = createHost();
    const fresh = '- [x] a\n- [x] b\n- [x] c\n- [ ] d';
    const stale = '- [x] a\n- [ ] b';
    let calls = 0;
    let resolveStale: (content: string) => void = () => undefined;
    host.readNoteContent = () => {
      calls += 1;
      if (calls === 2) {
        return new Promise<string>((resolve) => {
          resolveStale = resolve;
        });
      }
      return Promise.resolve(fresh);
    };
    const { containerEl, bar } = await mount(
      'name: Denom\nsource: tasks\nlegend: {current_progress}/{total}',
      host
    );
    const staleRefresh = bar.refreshDerived();
    const freshRefresh = bar.refreshDerived();
    await freshRefresh;
    resolveStale(stale);
    await staleRefresh;
    await flush();
    // Force the legend repaint a sibling interaction would trigger.
    (bar as unknown as { updateLegend(): void }).updateLegend();
    const legendEl = Array.from(containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toContain('3/4');
  });

  it('stays silent on reset after unload and says so on late Undo (R9 Claim 3)', async () => {
    const { host } = createHost();
    const { containerEl, bar } = await mount(
      'name: HonestReset\ninitialProgress: 50',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('contextmenu'));
    await flush();
    const resetNotice = Array.from(
      document.querySelectorAll<HTMLElement>('.notice')
    ).find((el) => el.textContent?.includes('HonestReset'));
    expect(resetNotice).toBeDefined();
    bar.onunload();
    resetNotice
      ?.querySelector<HTMLButtonElement>('.progress-bar-undo')
      ?.dispatchEvent(new MouseEvent('click'));
    await flush();
    const honest = Array.from(document.querySelectorAll('.notice')).some((el) =>
      el.textContent?.includes('was not undone')
    );
    expect(honest).toBe(true);
    // A reset attempted on the dead bar must not claim success either.
    (bar as unknown as { resetProgress(): void }).resetProgress();
    await flush();
    const falseClaim = Array.from(document.querySelectorAll('.notice')).some(
      (el) => el.textContent?.includes('Progress reset to 0 (HonestReset)')
    );
    expect(falseClaim).toBe(false);
  });

  it('writes the valid label when a mixed set has a blank top entry (R10)', async () => {
    const writeBack = vi.fn(
      (_path: string, _key: string, _value: number | string) =>
        Promise.resolve()
    );
    const { host } = createHost();
    host.writePropertyValue = writeBack;
    const { containerEl } = await mount(
      'name: Mixed\ntotal: 100\ninitialProgress: 95\nincrement: 5\nstatusTo: mood\nstatusRules: "50:Started,100:   "',
      host
    );
    const { trackEl } = queryFill(containerEl);
    trackEl.dispatchEvent(new MouseEvent('click', { button: 0 }));
    await flush();
    await flush();
    expect(writeBack).toHaveBeenCalledWith('notes/today.md', 'mood', 'Started');
  });

  it('renders {eta}, {perDay}, and {trend7} from recorded history', async () => {
    const { host, adapter } = createHost();
    const history: Record<string, number> = {};
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      history[todayISO(d)] = 50 - i;
    }
    adapter.content = JSON.stringify({
      'notes/today.md-Forecast': { date: todayISO(), progress: 50, history },
    });
    const futureDeadline = todayISO(new Date(Date.now() + 30 * 86400000));
    const { containerEl } = await mount(
      `name: Forecast\ntotal: 100\ndeadline: ${futureDeadline}\nlegend: "eta {eta} · {perDay}/day · trend {trend7}"`,
      host
    );
    const legendEl = Array.from(containerEl.children).at(-1) as HTMLElement;
    expect(legendEl.innerText).toMatch(/eta \d{4}-\d{2}-\d{2}/);
    expect(legendEl.innerText).toMatch(/\d+\/day/);
    expect(legendEl.innerText).not.toContain('{trend7}');
  });

  it('does not step the slider when keys are pressed on the gear button', async () => {
    const { host } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: GearKeys\ntotal: 100\nincrement: 10\ninitialProgress: 20',
      host
    );
    const { fillEl } = queryFill(containerEl);
    const gear = containerEl.querySelector<HTMLElement>('[data-gear-button]');
    expect(gear).not.toBeNull();
    gear?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    );
    await flush();
    expect(fillEl.style.width).toBe('20%');
    gear?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    );
    await flush();
    expect(fillEl.style.width).toBe('20%');
  });

  it('never renders or registers when unloaded during initial load', async () => {
    const { host } = createHost();
    let resolveLoad: (data: Record<string, unknown>) => void = () => undefined;
    const loadPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveLoad = resolve;
    });
    vi.spyOn(host.memory, 'load').mockImplementation(
      () => loadPromise as ReturnType<ProgressMemoryStore['load']>
    );
    const containerEl = document.createElement('div');
    document.body.appendChild(containerEl);
    const bar = new ProgressBar(
      host,
      'name: Zombie\ntotal: 100\ninitialProgress: 10',
      'notes/today.md',
      containerEl
    );
    bar.onload();
    bar.onunload();
    resolveLoad({});
    await bar.whenReady();
    await flush();
    expect(containerEl.querySelector('[style*="pointer"]')).toBeNull();
    expect(containerEl.children).toHaveLength(0);
  });

  it('uses dark color overrides when the system prefers dark', async () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query.includes('dark'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
      onchange: null,
    });
    try {
      const { host } = createHost();
      const { containerEl } = await mount(
        'name: Dark\ncolor: #ff0000\ncolorDark: #111111\nbackgroundColor: #eeeeee\nbackgroundColorDark: #222222\ninitialProgress: 50',
        host
      );
      const { trackEl, fillEl } = queryFill(containerEl);
      // happy-dom keeps the authored value verbatim (no rgb() normalization).
      expect(fillEl.style.backgroundColor).toBe('#111111');
      expect(trackEl.style.backgroundColor).toBe('#222222');
    } finally {
      window.matchMedia = original;
    }
  });
});
