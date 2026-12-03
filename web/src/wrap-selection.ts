/*
 * Typed Markdown delimiter over a selection: the character goes on each side of every non-empty range and the
 * inner text stays selected, so a second keystroke gives `**x**` or `~~x~~`.
 */
import { ChangeSet, type ChangeSpec, EditorSelection, type EditorState, type Extension, type SelectionRange, type Text, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

export const WRAP_CHARACTERS = '*_~`$';

export function isWrapInput(text: string): boolean {
  return text.length === 1 && WRAP_CHARACTERS.includes(text);
}

function hasSelectedText(selection: EditorSelection): boolean {
  for (const range of selection.ranges) if (!range.empty) return true;
  return false;
}

function wrapRange(range: SelectionRange, character: string): { changes: ChangeSpec; range: SelectionRange } {
  if (range.empty) return { changes: { from: range.head, insert: character }, range: EditorSelection.cursor(range.head + 1) };
  const inner = range.anchor < range.head
    ? EditorSelection.range(range.from + 1, range.to + 1)
    : EditorSelection.range(range.to + 1, range.from + 1);
  return { changes: [{ from: range.from, insert: character }, { from: range.to, insert: character }], range: inner };
}

/** The typed `character` around each non-empty range, inserted at each caret. */
export function wrapSelection(state: EditorState, character: string): TransactionSpec {
  return state.changeByRange((range) => wrapRange(range, character));
}

function onInput(view: EditorView, from: number, to: number, text: string): boolean {
  const selection = view.state.selection;
  if (view.composing || !isWrapInput(text) || !hasSelectedText(selection)) return false;
  // The browser changed only the main range; any other input is not a replacement of the selection.
  if (from !== selection.main.from || to !== selection.main.to) return false;
  view.dispatch(wrapSelection(view.state, text), { scrollIntoView: true, userEvent: 'input.type' });
  return true;
}

/** A remembered range that the composition replaced by one char; `fromB..toB` are positions after the composition. */
interface ReplacedRange { fromB: number; toB: number; text: string; backward: boolean }

function isSingleLine(state: EditorState, range: SelectionRange): boolean {
  return state.doc.lineAt(range.from).number === state.doc.lineAt(range.to).number;
}

function rememberedRange(remembered: EditorState, from: number, to: number): SelectionRange | null {
  for (const range of remembered.selection.ranges) {
    if (range.from === from && range.to === to && !range.empty && isSingleLine(remembered, range)) return range;
  }
  return null;
}

/** The replaced ranges and the committed char, or null when a change is not one char over a remembered range. */
function collectReplacedRanges(remembered: EditorState, changes: ChangeSet, replaced: ReplacedRange[]): string | null {
  let valid = true;
  let insertedText: string | null = null;
  let committed: string | null = null;
  const main = remembered.selection.main;
  changes.iterChanges((fromA: number, toA: number, fromB: number, toB: number, inserted: Text) => {
    if (!valid) return;
    const range = rememberedRange(remembered, fromA, toA);
    const text = inserted.toString();
    if (range === null || text.length !== 1 || (insertedText !== null && insertedText !== text)) {
      valid = false;
      return;
    }
    insertedText = text;
    if (fromA === main.from && toA === main.to) committed = text;
    replaced.push({ fromB, toB, text: remembered.sliceDoc(fromA, toA), backward: range.anchor > range.head });
  });
  return valid ? committed : null;
}

function replacedRangeAt(replaced: ReplacedRange[], range: SelectionRange): ReplacedRange | null {
  for (const candidate of replaced) if (range.from >= candidate.fromB && range.to <= candidate.toB) return candidate;
  return null;
}

function innerRange(replaced: ReplacedRange, wrap: ChangeSet): SelectionRange {
  const from = wrap.mapPos(replaced.fromB, -1) + 1;
  const to = from + replaced.text.length;
  return replaced.backward ? EditorSelection.range(to, from) : EditorSelection.range(from, to);
}

/** The wrap after a dead-key composition, or null when `changes` is not one wrap char over remembered single-line ranges. */
export function deadKeyWrap(remembered: EditorState, changes: ChangeSet, current: EditorState): TransactionSpec | null {
  const replaced: ReplacedRange[] = [];
  const committed = collectReplacedRanges(remembered, changes, replaced);
  if (committed === null || !isWrapInput(committed)) return null;
  const specs: ChangeSpec[] = [];
  for (const range of replaced) specs.push({ from: range.fromB, to: range.toB, insert: committed + range.text + committed });
  const wrap = current.changes(specs);
  const ranges: SelectionRange[] = [];
  for (const range of current.selection.ranges) {
    const replacedRange = replacedRangeAt(replaced, range);
    ranges.push(replacedRange === null ? range.map(wrap) : innerRange(replacedRange, wrap));
  }
  return { changes: wrap, selection: EditorSelection.create(ranges, current.selection.mainIndex) };
}

/*
 * A dead key starts a composition whose pending char replaces the selection before the commit key, so the
 * selection is lost before any input handler runs. The state at the dead key is remembered and the wrap is
 * rebuilt after the composition ends.
 */
class DeadKeyWrap {
  private remembered: EditorState | null = null;
  private changes: ChangeSet | null = null;

  onKeyDown(event: KeyboardEvent, view: EditorView): boolean {
    if (event.isComposing) return false;
    const main = view.state.selection.main;
    if (event.key === 'Dead' && !main.empty && isSingleLine(view.state, main)) {
      this.remembered = view.state;
      this.changes = ChangeSet.empty(view.state.doc.length);
    } else if (event.key !== 'Dead') {
      this.clear();
    }
    return false;
  }

  update(update: ViewUpdate): void {
    if (this.changes !== null && update.docChanged) this.changes = this.changes.compose(update.changes);
  }

  onCompositionEnd(view: EditorView): boolean {
    // CodeMirror flushes the last composition change in a microtask after `compositionend`.
    if (this.remembered !== null) setTimeout(() => this.check(view), 0);
    return false;
  }

  private check(view: EditorView): void {
    if (this.remembered === null || this.changes === null) return;
    const spec = deadKeyWrap(this.remembered, this.changes, view.state);
    this.clear();
    if (spec !== null) view.dispatch(spec, { scrollIntoView: true, userEvent: 'input.type' });
  }

  private clear(): void {
    this.remembered = null;
    this.changes = null;
  }
}

const deadKeyWrapPlugin = ViewPlugin.fromClass(DeadKeyWrap, {
  eventHandlers: {
    keydown(event, view) { return this.onKeyDown(event, view); },
    compositionend(_event, view) { return this.onCompositionEnd(view); },
  },
});

export const wrapSelectionInput: Extension = [EditorView.inputHandler.of(onInput), deadKeyWrapPlugin];
