/**
 * Minimal runtime stand-in for the `obsidian` module, used ONLY by Vitest
 * (see vitest.config.mts alias). The real `obsidian` npm package ships type
 * definitions without runtime JavaScript - the actual implementation is
 * provided by the Obsidian application itself and stays external in bundles.
 *
 * Only what the unit-tested components touch is implemented here.
 */

/**
 * Minimal `Notice` stand-in: records the message (and any action button
 * the plugin appends) in the DOM so tests can assert the undo affordance.
 */
export class Notice {
  readonly noticeEl: HTMLDivElement;
  constructor(message: string) {
    this.noticeEl = document.createElement('div');
    this.noticeEl.className = 'notice';
    this.noticeEl.textContent = message;
    document.body.appendChild(this.noticeEl);
  }
  hide(): void {
    this.noticeEl.remove();
  }
}

/** Element with the Obsidian `empty`/`createEl` extensions the modals use. */
type AugmentedElement = HTMLDivElement & {
  empty: () => void;
  createEl: (
    tag: string,
    opts?: { text?: string; cls?: string; type?: string; value?: string }
  ) => HTMLElement;
};

/**
 * Minimal `Modal` stand-in: a content element pre-augmented with the
 * Obsidian DOM extensions (`empty`, `createEl`) our modals call, so
 * `onOpen` can run in happy-dom exactly as in the app.
 */
export class Modal {
  readonly contentEl: HTMLDivElement;
  constructor(_app?: unknown) {
    const el = document.createElement('div') as unknown as AugmentedElement;
    el.empty = () => {
      el.replaceChildren();
    };
    (
      el as unknown as {
        createEl: (
          tag: string,
          opts?: { text?: string; cls?: string; type?: string; value?: string }
        ) => HTMLElement;
      }
    ).createEl = (
      tag: string,
      opts?: { text?: string; cls?: string; type?: string; value?: string }
    ): HTMLElement => {
      const child = document.createElement(tag);
      if (opts?.text !== undefined) {
        child.textContent = opts.text;
      }
      if (opts?.cls !== undefined) {
        child.className = opts.cls;
      }
      if (opts?.type !== undefined) {
        child.setAttribute('type', opts.type);
      }
      if (opts?.value !== undefined) {
        (child as HTMLInputElement).value = opts.value;
      }
      el.appendChild(child);
      return child;
    };
    this.contentEl = el;
  }
  open(): void {
    document.body.appendChild(this.contentEl);
    this.onOpen();
  }
  close(): void {
    this.contentEl.remove();
  }
  onOpen(): void {
    // Overridden by plugin modals.
  }
}

/** Minimal base class mirroring Obsidian's MarkdownRenderChild lifecycle API. */
export class MarkdownRenderChild {
  constructor(public readonly containerEl: HTMLElement) {}

  /**
   * Mirror of `Component.registerDomEvent`: binds the listener and lets the
   * component own it. Tests rely on real DOM listeners being attached so they
   * can dispatch genuine events.
   */
  registerDomEvent<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void
  ): void {
    el.addEventListener(type, listener as EventListener);
  }
}
