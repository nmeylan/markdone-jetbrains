/*
 * Typed Markdown delimiter over a selection: the character goes on each side of every non-empty range and the
 * inner text stays selected, so a second keystroke gives `**x**` or `~~x~~`.
 */
import { type ChangeSpec, EditorSelection, type EditorState, type Extension, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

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

export const wrapSelectionInput: Extension = EditorView.inputHandler.of(onInput);
