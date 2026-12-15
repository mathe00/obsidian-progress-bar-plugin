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
    opts?: { text?: string; cls?: string; type?: string; value?: string },
    callback?: (el: HTMLElement) => void
  ) => HTMLElement;
};

/** Attach Obsidian's `empty`/`createEl` DOM extensions to an element. */
function augmentElement(el: HTMLDivElement): AugmentedElement {
  const augmented = el as unknown as AugmentedElement;
  augmented.empty = () => {
    augmented.replaceChildren();
  };
  (
    augmented as unknown as {
      createEl: (
        tag: string,
        opts?: { text?: string; cls?: string; type?: string; value?: string },
        callback?: (el: HTMLElement) => void
      ) => HTMLElement;
    }
  ).createEl = (
    tag: string,
    opts?: { text?: string; cls?: string; type?: string; value?: string },
    callback?: (el: HTMLElement) => void
  ): HTMLElement => {
    // Children are augmented too: Obsidian code chains ul.createEl('li').
    const child = augmentElement(document.createElement(tag) as HTMLDivElement);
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
    augmented.appendChild(child);
    if (callback !== undefined) {
      callback(child);
    }
    return child;
  };
  return augmented;
}

/**
 * Minimal `Modal` stand-in: a content element pre-augmented with the
 * Obsidian DOM extensions (`empty`, `createEl`) our modals call, so
 * `onOpen` can run in happy-dom exactly as in the app.
 */
export class Modal {
  readonly contentEl: HTMLDivElement;
  constructor(_app?: unknown) {
    this.contentEl = augmentElement(document.createElement('div'));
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

/** Minimal `BasesView` stand-in: only what subclassing needs at import. */
export class BasesView {
  type = '';
  app: unknown;
  data: unknown;
  constructor(controller?: unknown) {
    this.app = controller;
  }
  onDataUpdated(): void {
    return;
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

/** Minimal `TextComponent` stand-in backed by a real `<input>`. */
export class TextComponent {
  readonly inputEl: HTMLInputElement;
  constructor() {
    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
  }
  setPlaceholder(value: string): this {
    this.inputEl.placeholder = value;
    return this;
  }
  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }
  onChange(callback: (value: string) => void): this {
    this.inputEl.addEventListener('input', () => {
      callback(this.inputEl.value);
    });
    return this;
  }
}

/** Minimal `DropdownComponent` stand-in backed by a real `<select>`. */
export class DropdownComponent {
  readonly selectEl: HTMLSelectElement;
  constructor() {
    this.selectEl = document.createElement('select');
  }
  addOption(value: string, label: string): this {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    this.selectEl.appendChild(option);
    return this;
  }
  setValue(value: string): this {
    this.selectEl.value = value;
    return this;
  }
  onChange(callback: (value: string) => void): this {
    this.selectEl.addEventListener('change', () => {
      callback(this.selectEl.value);
    });
    return this;
  }
}

/** Minimal `ToggleComponent` stand-in backed by a real checkbox. */
export class ToggleComponent {
  readonly inputEl: HTMLInputElement;
  constructor() {
    this.inputEl = document.createElement('input');
    this.inputEl.type = 'checkbox';
  }
  setValue(value: boolean): this {
    this.inputEl.checked = value;
    return this;
  }
  onChange(callback: (value: boolean) => void): this {
    this.inputEl.addEventListener('change', () => {
      callback(this.inputEl.checked);
    });
    return this;
  }
}

/**
 * Minimal `Setting` stand-in: builds `.setting-item` rows whose name,
 * description, and real control elements tests can query and drive.
 */
export class Setting {
  readonly settingEl: HTMLDivElement;
  private readonly controlEl: HTMLDivElement;
  private readonly infoEl: HTMLDivElement;
  constructor(parentEl?: HTMLElement) {
    this.settingEl = document.createElement('div');
    this.settingEl.className = 'setting-item';
    this.infoEl = document.createElement('div');
    this.controlEl = document.createElement('div');
    this.controlEl.className = 'setting-item-control';
    this.settingEl.append(this.infoEl, this.controlEl);
    parentEl?.appendChild(this.settingEl);
  }
  setName(name: string): this {
    const el = document.createElement('div');
    el.className = 'setting-item-name';
    el.textContent = name;
    this.infoEl.appendChild(el);
    return this;
  }
  setDesc(desc: string): this {
    const el = document.createElement('div');
    el.className = 'setting-item-desc';
    el.textContent = desc;
    this.infoEl.appendChild(el);
    return this;
  }
  addText(callback: (text: TextComponent) => void): this {
    const component = new TextComponent();
    this.controlEl.appendChild(component.inputEl);
    callback(component);
    return this;
  }
  addDropdown(callback: (dropdown: DropdownComponent) => void): this {
    const component = new DropdownComponent();
    this.controlEl.appendChild(component.selectEl);
    callback(component);
    return this;
  }
  addToggle(callback: (toggle: ToggleComponent) => void): this {
    const component = new ToggleComponent();
    this.controlEl.appendChild(component.inputEl);
    callback(component);
    return this;
  }
}

/** Minimal `PluginSettingTab` stand-in with an augmented container. */
export class PluginSettingTab {
  readonly containerEl: HTMLDivElement;
  constructor(_app?: unknown, _plugin?: unknown) {
    this.containerEl = augmentElement(document.createElement('div'));
  }
  display(): void {
    // Overridden by the plugin settings tab.
  }
}
