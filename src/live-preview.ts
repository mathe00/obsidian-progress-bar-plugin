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

/** Find progress-bar fences (singular + plural, CRLF tolerant). */
export function findProgressFences(text: string): ProgressFence[] {
  const fences: ProgressFence[] = [];
  const pattern = /```(progress-bars?)[^\S\r\n]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    fences.push({
      from: match.index,
      to: match.index + match[0].length,
      kind: match[1] === 'progress-bars' ? 'group' : 'single',
      source: match[2] ?? '',
    });
  }
  return fences;
}

class ProgressWidget extends WidgetType {
  constructor(
    private readonly kind: 'single' | 'group',
    private readonly source: string,
    private readonly notePath: string,
    private readonly host: ProgressBarHost
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof ProgressWidget &&
      other.kind === this.kind &&
      other.source === this.source &&
      other.notePath === this.notePath
    );
  }

  override toDOM(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'progress-bar-live-widget';
    if (this.kind === 'single') {
      const bar = new ProgressBar(this.host, this.source, this.notePath, el);
      bar.load();
      return el;
    }
    const group = parseBarGroup(this.source, this.host.settings);
    if (group.title !== '') {
      const heading = document.createElement('h4');
      heading.textContent = group.title;
      el.appendChild(heading);
    }
    for (const barOptions of group.bars) {
      const child = document.createElement('div');
      el.appendChild(child);
      const bar = new ProgressBar(
        this.host,
        '',
        this.notePath,
        child,
        barOptions
      );
      bar.load();
    }
    return el;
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
