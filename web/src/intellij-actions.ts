/*
 * IntelliJ editor actions run in the page (protocol 2.12 `editorAction`): the IDE resolves the key with the user's
 * keymap and sends the action ID; the page runs the matching command on the active document.
 */
import {
  cursorDocEnd,
  cursorDocStart,
  cursorLineBoundaryBackward,
  cursorLineBoundaryForward,
  cursorPageDown,
  cursorPageUp,
  deleteLine,
  moveLineDown,
  moveLineUp,
  selectAll,
  selectDocEnd,
  selectDocStart,
  selectLineBoundaryBackward,
  selectLineBoundaryForward,
  selectPageDown,
  selectPageUp,
  selectParentSyntax,
} from '@codemirror/commands';
import { type ChangeSpec, CharCategory, EditorSelection, type EditorState, type Line, type SelectionRange, StateEffect, StateField, type Transaction } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';

import { awaitingDoubleClick } from './edit-mode';
import type { EditorActionId } from './protocol';

const EMPTY: readonly EditorSelection[] = [];
const pushSelection = StateEffect.define<EditorSelection>();
const popSelection = StateEffect.define<null>();

/** A push or pop changes the stack; any other selection change or edit clears it. */
function updateSelectionStack(stack: readonly EditorSelection[], tr: Transaction): readonly EditorSelection[] {
  for (const effect of tr.effects) {
    if (effect.is(pushSelection)) return [...stack, effect.value];
    if (effect.is(popSelection)) return stack.slice(0, -1);
  }
  return tr.selection !== undefined || tr.docChanged ? EMPTY : stack;
}

/** Selections replaced by `EditorSelectWord`, restored by `EditorUnSelectWord` (one stack per document). */
export const selectionStack = StateField.define<readonly EditorSelection[]>({ create: () => EMPTY, update: updateSelectionStack });

/** The selection `selectParentSyntax` would set, or null when nothing grows. */
function parentSyntaxSelection(state: EditorState): EditorSelection | null {
  const out: Transaction[] = [];
  if (!selectParentSyntax({ state, dispatch: (tr) => out.push(tr) })) return null;
  return out[0]?.selection ?? null;
}

function selectWord(view: EditorView): boolean {
  const before = view.state.selection;
  let next: EditorSelection | null = null;
  if (before.main.empty) {
    const word = view.state.wordAt(before.main.head);
    if (word !== null) next = before.replaceRange(EditorSelection.range(word.from, word.to));
  }
  if (next === null) next = parentSyntaxSelection(view.state);
  if (next === null) return false;
  view.dispatch({ selection: next, effects: pushSelection.of(before), scrollIntoView: true, userEvent: 'select' });
  return true;
}

function unselectWord(view: EditorView): boolean {
  const stack = view.state.field(selectionStack);
  const previous = stack[stack.length - 1];
  if (previous === undefined) return false;
  view.dispatch({ selection: previous, effects: popSelection.of(null), scrollIntoView: true, userEvent: 'select' });
  return true;
}

/** Empty range: its line below, caret at the same column in the copy. Else: its text after itself, copy selected. */
function duplicateRange(state: EditorState, range: SelectionRange): { changes: ChangeSpec; range: SelectionRange } {
  if (range.empty) {
    const line = state.doc.lineAt(range.head);
    return { changes: { from: line.to, insert: '\n' + line.text }, range: EditorSelection.cursor(range.head + line.length + 1) };
  }
  const text = state.sliceDoc(range.from, range.to);
  return { changes: { from: range.to, insert: text }, range: EditorSelection.range(range.to, range.to + text.length) };
}

function duplicate(view: EditorView): boolean {
  const state = view.state;
  view.dispatch(state.changeByRange((range) => duplicateRange(state, range)), { scrollIntoView: true, userEvent: 'input.duplicate' });
  return true;
}

function leadingBlanks(text: string): number {
  let count = 0;
  while (count < text.length && (text[count] === ' ' || text[count] === '\t')) count++;
  return count;
}

/**
 * Joins the lines of `range` (at least its line and the next one): each line break and the leading blanks of the
 * next line become one space, or nothing when the next line is blank. Caret at the last join point.
 */
function joinRange(state: EditorState, range: SelectionRange): { changes: ChangeSpec[]; range: SelectionRange } {
  const doc = state.doc;
  const first = doc.lineAt(range.from).number;
  const last = Math.min(doc.lines, Math.max(first + 1, doc.lineAt(range.to).number));
  const changes: ChangeSpec[] = [];
  let shift = 0;
  let caret = range.head;
  for (let number = first; number < last; number++) {
    const line = doc.line(number);
    const next = doc.line(number + 1);
    const nextText = next.text;
    const blanks = leadingBlanks(nextText);
    const insert = blanks === nextText.length ? '' : ' ';
    const to = next.from + blanks;
    changes.push({ from: line.to, to, insert });
    caret = line.to + shift;
    shift += insert.length - (to - line.to);
  }
  return { changes, range: EditorSelection.cursor(caret) };
}

function joinLines(view: EditorView): boolean {
  const state = view.state;
  const spec = state.changeByRange((range) => joinRange(state, range));
  if (spec.changes.empty) return false;
  view.dispatch(spec, { scrollIntoView: true, userEvent: 'delete.join' });
  return true;
}

/** IntelliJ caret stop of the "Caret movement" option: at a word or line start, end, both, or none. */
type CaretStop = 'none' | 'start' | 'end' | 'both';
interface CaretStopPolicy {
  word: CaretStop;
  line: CaretStop;
}
interface CaretStops {
  backward: CaretStopPolicy;
  forward: CaretStopPolicy;
}

/** The IntelliJ default "Caret movement" option. */
const CARET_STOPS: CaretStops = {
  backward: { word: 'start', line: 'end' },
  forward: { word: 'end', line: 'start' },
};

function matchesStop(stop: CaretStop, atStart: boolean, atEnd: boolean): boolean {
  switch (stop) {
    case 'none':
      return false;
    case 'start':
      return atStart;
    case 'end':
      return atEnd;
    case 'both':
      return atStart || atEnd;
  }
}

/** Whether `pos` in `line` (`text` = its text) is a stop of `policy`; a line break or the document edge counts as space. */
function isStop(categorize: (char: string) => CharCategory, line: Line, text: string, pos: number, policy: CaretStopPolicy): boolean {
  if (matchesStop(policy.line, pos === line.from, pos === line.to)) return true;
  const offset = pos - line.from;
  const before = offset === 0 ? CharCategory.Space : categorize(text.charAt(offset - 1));
  const after = offset === text.length ? CharCategory.Space : categorize(text.charAt(offset));
  return matchesStop(policy.word, after !== CharCategory.Space && after !== before, before !== CharCategory.Space && before !== after);
}

function nextStop(state: EditorState, from: number, policy: CaretStopPolicy): number {
  const doc = state.doc;
  const categorize = state.charCategorizer(from);
  for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
    const text = line.text;
    for (let pos = Math.max(from + 1, line.from); pos <= line.to; pos++) {
      if (isStop(categorize, line, text, pos, policy)) return pos;
    }
    if (line.number === doc.lines) return doc.length;
  }
}

function previousStop(state: EditorState, from: number, policy: CaretStopPolicy): number {
  const doc = state.doc;
  const categorize = state.charCategorizer(from);
  for (let line = doc.lineAt(from); ; line = doc.line(line.number - 1)) {
    const text = line.text;
    for (let pos = Math.min(from - 1, line.to); pos >= line.from; pos--) {
      if (isStop(categorize, line, text, pos, policy)) return pos;
    }
    if (line.number === 1) return 0;
  }
}

/** Moves each range to the next (or previous) word or line stop of `policy`; `extend` keeps the anchor. */
function moveByWordStop(view: EditorView, forward: boolean, extend: boolean, policy: CaretStopPolicy): void {
  const state = view.state;
  const ranges: SelectionRange[] = [];
  for (const range of state.selection.ranges) {
    const stop = forward ? nextStop(state, range.head, policy) : previousStop(state, range.head, policy);
    ranges.push(extend ? EditorSelection.range(range.anchor, stop) : EditorSelection.cursor(stop));
  }
  view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: 'select' });
}

type WordMoveActionId = Extract<EditorActionId, 'EditorPreviousWord' | 'EditorNextWord' | 'EditorPreviousWordWithSelection' | 'EditorNextWordWithSelection'>;

interface WordMove {
  forward: boolean;
  extend: boolean;
}

const WORD_MOVES: Record<WordMoveActionId, WordMove> = {
  EditorPreviousWord: { forward: false, extend: false },
  EditorNextWord: { forward: true, extend: false },
  EditorPreviousWordWithSelection: { forward: false, extend: true },
  EditorNextWordWithSelection: { forward: true, extend: true },
};

function isWordMove(action: EditorActionId): action is WordMoveActionId {
  return Object.hasOwn(WORD_MOVES, action);
}

const COMMANDS: Record<Exclude<EditorActionId, WordMoveActionId>, Command> = {
  EditorLineStart: cursorLineBoundaryBackward,
  EditorLineEnd: cursorLineBoundaryForward,
  EditorLineStartWithSelection: selectLineBoundaryBackward,
  EditorLineEndWithSelection: selectLineBoundaryForward,
  EditorTextStart: cursorDocStart,
  EditorTextEnd: cursorDocEnd,
  EditorTextStartWithSelection: selectDocStart,
  EditorTextEndWithSelection: selectDocEnd,
  EditorPageUp: cursorPageUp,
  EditorPageDown: cursorPageDown,
  EditorPageUpWithSelection: selectPageUp,
  EditorPageDownWithSelection: selectPageDown,
  EditorDeleteLine: deleteLine,
  EditorDuplicate: duplicate,
  MoveLineUp: moveLineUp,
  MoveLineDown: moveLineDown,
  EditorJoinLines: joinLines,
  $SelectAll: selectAll,
  EditorSelectWord: selectWord,
  EditorUnSelectWord: unselectWord,
};

function isEditAction(action: EditorActionId): boolean {
  switch (action) {
    case 'EditorDeleteLine':
    case 'EditorDuplicate':
    case 'MoveLineUp':
    case 'MoveLineDown':
    case 'EditorJoinLines':
      return true;
    default:
      return false;
  }
}

function canEdit(state: EditorState): boolean {
  return !state.readOnly && !state.facet(awaitingDoubleClick);
}

/** Runs `action` on the document of `view`; edit actions do nothing while it is read-only or waits for a double-click. */
export function runEditorAction(view: EditorView, action: EditorActionId): void {
  if (isWordMove(action)) {
    const word = WORD_MOVES[action];
    moveByWordStop(view, word.forward, word.extend, word.forward ? CARET_STOPS.forward : CARET_STOPS.backward);
    return;
  }
  if (isEditAction(action) && !canEdit(view.state)) return;
  COMMANDS[action](view);
}
