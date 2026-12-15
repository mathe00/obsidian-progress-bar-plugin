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
 * Strip blockquote/list container prefixes (repeatedly) for fence
 * matching: `> ```progress-bar`, `- ```progress-bar`, `1. ```…`.
 * Pure top-level indentation beyond 3 spaces is intentionally not
 * stripped — in Markdown that is an indented code sample, and the
 * Reading-view processor does not fire there either (R7 A6 scope).
 */
function stripContainerPrefix(line: string): string {
  let stripped = line;
  for (;;) {
    const marker = /^\s{0,3}(?:>\s?|[-*+]\s+|\d{1,9}[.)]\s+)/.exec(stripped);
    if (marker === null) {
      return stripped;
    }
    stripped = stripped.slice(marker[0].length);
  }
}

/**
 * Find progress-bar fences by line scan (singular + plural, CRLF and
 * info-string tolerant, nested-code-sample aware, container aware):
 * a fence nested inside another fenced block is sample text, not a
 * live bar, and a four-backtick fence closes only on a >=4-backtick
 * line (R6 D3). Fences in blockquotes/list items match after
 * container stripping — Reading view renders them via Obsidian's
 * processor, so Live Preview must agree (R7 A6). A backtick fence
 * whose info string contains a backtick is a code span, not an
 * opening fence (CommonMark), so a ```code``` one-liner no longer
 * swallows the next real bar as its body.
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
    container: boolean;
    bodyLines: string[];
  } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const lineStart = offset;
    offset += rawLine.length + 1;
    if (inFence !== null) {
      const candidate = inFence.container ? stripContainerPrefix(line) : line;
      const close = new RegExp(
        `^\\s{0,3}${inFence.char}{${inFence.len},}\\s*$`
      ).test(candidate);
      if (close) {
        if (inFence.kind !== 'other') {
          fences.push({
            from: inFence.start,
            to: lineStart + rawLine.length,
            kind: inFence.kind,
            source:
              inFence.bodyLines.length > 0
                ? `${inFence.bodyLines.join('\n')}\n`
                : '',
          });
        }
        inFence = null;
      } else if (inFence.kind !== 'other') {
        inFence.bodyLines.push(candidate);
      }
      continue;
    }
    const match = stripContainerPrefix(line);
    const fenceRun = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(match);
    if (fenceRun?.[1] !== undefined && fenceRun[2] !== undefined) {
      const run = fenceRun[1];
      const rest = fenceRun[2];
      const char = run[0] as string;
      if (char === '`' && rest.includes('`')) {
        continue; // code span one-liner, not a fence opening
      }
      const progress = /^\s*(progress-bars?)\b/.exec(rest);
      inFence = {
        char,
        len: run.length,
        kind:
          progress?.[1] === undefined
            ? 'other'
            : progress[1] === 'progress-bars'
              ? 'group'
              : 'single',
        start: lineStart,
        container: match !== line,
        bodyLines: [],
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
  let lastFingerprint = '';
  const field = StateField.define<ReturnType<typeof buildDecorations>>({
    create(state) {
      lastPath = state.field(editorInfoField, false)?.file?.path ?? '';
      lastFingerprint = JSON.stringify(host.settings);
      return buildDecorations(state.doc.toString(), host, lastPath);
    },
    update(value, tr) {
      const path = tr.state.field(editorInfoField, false)?.file?.path ?? '';
      const fingerprint = JSON.stringify(host.settings);
      // Settings-only changes rebuild too (opportunistic R7 A5 fix):
      // widget eq() already compares fingerprints, but the cached
      // decorations were never recomputed to consult it.
      if (
        !tr.docChanged &&
        path === lastPath &&
        fingerprint === lastFingerprint
      ) {
        return value;
      }
      lastPath = path;
      lastFingerprint = fingerprint;
      return buildDecorations(tr.newDoc.toString(), host, path);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return field;
}
