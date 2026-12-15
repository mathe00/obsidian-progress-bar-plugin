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

  it('backfills a day through the modal and persists it to history', async () => {
    const { host, adapter } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: Fill\ntotal: 100\nhistoryView: chart',
      host
    );
    const cell = containerEl.querySelector<HTMLElement>('[data-history-cell]');
    expect(cell).not.toBeNull();
    cell?.dispatchEvent(new MouseEvent('click'));
    await flush();

    const numberInput = document.querySelector<HTMLInputElement>(
      '.notice input[type="number"], input[type="number"]'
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
    expect(
      Object.values(saved['notes/today.md-Fill']?.history ?? {})
    ).toContain(77);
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

  it('updates today progress when backfilling today', async () => {
    const { host, adapter } = createHost({ withApp: true });
    const { containerEl } = await mount(
      'name: TodayFill\ntotal: 100\nhistoryView: chart\ninitialProgress: 10',
      host
    );
    const cells = containerEl.querySelectorAll<HTMLElement>(
      '[data-history-cell]'
    );
    const todayCell = cells[cells.length - 1];
    todayCell?.dispatchEvent(new MouseEvent('click'));
    await flush();
    const numberInput = document.querySelector<HTMLInputElement>(
      'input[type="number"]'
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
