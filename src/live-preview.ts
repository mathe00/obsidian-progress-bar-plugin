/**
 * Live Preview widget extension (outsider P3): in the editing view,
 * ```progress-bar / ```progress-bars fences are replaced by real
 * interactive bars via a CodeMirror StateField (block replacements
 * must come from a StateField — ViewPlugin decorations throw).
 * Reading view keeps using the markdown processor; both paths funnel
 * into the same ProgressBar component, so semantics never diverge.
 */

import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { RangeSetBuilder, StateField, type Extension } from '@codemirror/state';
import { editorInfoField } from 'obsidian';
import { ProgressBar, type ProgressBarHost } from './progress-bar';
import { parseBarGroup } from './utils';

export interface ProgressFence {
  from: number;
  to: number;
  kind: 'single' | 'group';
  source: string;
}

/**
 * Find progress-bar fences by line scan (singular + plural, CRLF and
 * info-string tolerant, nested-code-sample aware): a fence nested
 * inside another fenced block is sample text, not a live bar, and a
 * four-backtick fence closes only on a >=4-backtick line (R6 D3).
 */
export function findProgressFences(text: string): ProgressFence[] {
  const fences: ProgressFence[] = [];
  const lines = text.split('\n');
  let offset = 0;
  let inFence: {
    char: string;
    len: number;
    kind: 'single' | 'group' | 'other';
    start: number;
    bodyStart: number;
  } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const lineStart = offset;
    offset += rawLine.length + 1;
    if (inFence !== null) {
      const close = new RegExp(
        `^\\s{0,3}${inFence.char}{${inFence.len},}\\s*$`
      ).test(line);
      if (close) {
        if (inFence.kind !== 'other') {
          fences.push({
            from: inFence.start,
            to: lineStart + rawLine.length,
            kind: inFence.kind,
            source: text.slice(inFence.bodyStart, lineStart),
          });
        }
        inFence = null;
      }
      continue;
    }
    const open = /^\s{0,3}(`{3,}|~{3,})\s*(progress-bars?)\b.*$/.exec(line);
    if (open?.[1] !== undefined && open[2] !== undefined) {
      inFence = {
        char: open[1][0] as string,
        len: open[1].length,
        kind: open[2] === 'progress-bars' ? 'group' : 'single',
        start: lineStart,
        bodyStart: lineStart + rawLine.length + 1,
      };
      continue;
    }
    const otherOpen = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (otherOpen?.[1] !== undefined) {
      inFence = {
        char: otherOpen[1][0] as string,
        len: otherOpen[1].length,
        kind: 'other',
        start: lineStart,
        bodyStart: lineStart + rawLine.length + 1,
      };
    }
  }
  return fences;
}

class ProgressWidget extends WidgetType {
  private readonly bars: ProgressBar[] = [];
  /** Settings fingerprint at creation: eq() must notice setting edits. */
  private readonly settingsFingerprint: string;
  constructor(
    private readonly kind: 'single' | 'group',
    private readonly source: string,
    private readonly notePath: string,
    private readonly host: ProgressBarHost
  ) {
    super();
    this.settingsFingerprint = JSON.stringify(host.settings);
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof ProgressWidget &&
      other.kind === this.kind &&
      other.source === this.source &&
      other.notePath === this.notePath &&
      other.settingsFingerprint === this.settingsFingerprint
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const el = view.dom.ownerDocument.createElement('div');
    el.className = 'progress-bar-live-widget';
    if (this.kind === 'single') {
      const bar = new ProgressBar(this.host, this.source, this.notePath, el);
      this.bars.push(bar);
      bar.load();
      return el;
    }
    const group = parseBarGroup(this.source, this.host.settings);
    if (group.title !== '') {
      const heading = view.dom.ownerDocument.createElement('h4');
      heading.textContent = group.title;
      el.appendChild(heading);
    }
    for (const barOptions of group.bars) {
      const child = view.dom.ownerDocument.createElement('div');
      el.appendChild(child);
      const bar = new ProgressBar(
        this.host,
        '',
        this.notePath,
        child,
        barOptions
      );
      this.bars.push(bar);
      bar.load();
    }
    return el;
  }

  /**
   * CM6 calls this when the widget leaves the editor (edit, scroll
   * re-render, view close): unload every bar so instances, the
   * perfect-day registry, intervals, and pending persists are
   * released instead of leaking per edit (dialectic R6 S1).
   */
  override destroy(): void {
    for (const bar of this.bars) {
      bar.unload();
    }
    this.bars.length = 0;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

/** Build replace-decorations for every progress fence in `text`. */
export function buildDecorations(
  text: string,
  host: ProgressBarHost,
  notePath: string
): ReturnType<RangeSetBuilder<Decoration>['finish']> {
  const builder = new RangeSetBuilder<Decoration>();
  for (const fence of findProgressFences(text)) {
    builder.add(
      fence.from,
      fence.to,
      Decoration.replace({
        widget: new ProgressWidget(fence.kind, fence.source, notePath, host),
      })
    );
  }
  return builder.finish();
}

/** The editor extension: rebuilds decorations on doc/file changes. */
export function livePreviewExtension(host: ProgressBarHost): Extension {
  let lastPath = '';
  const field = StateField.define<ReturnType<typeof buildDecorations>>({
    create(state) {
      lastPath = state.field(editorInfoField, false)?.file?.path ?? '';
      return buildDecorations(state.doc.toString(), host, lastPath);
    },
    update(value, tr) {
      const path = tr.state.field(editorInfoField, false)?.file?.path ?? '';
      if (!tr.docChanged && path === lastPath) {
        return value;
      }
      lastPath = path;
      return buildDecorations(tr.newDoc.toString(), host, path);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return field;
}
