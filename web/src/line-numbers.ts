/*
 * Line numbers (`settings.lineNumbers`): doc line numbers in a gutter next to the text, `absolute`
 * or `relative` to the line of the main selection head. A block widget shows the number of its first
 * doc line. The caret line number gets `cm-activeLineGutter` (main selection only).
 */
import { Compartment, type EditorState, type Extension, RangeSet } from '@codemirror/state';
import { type BlockInfo, EditorView, GutterMarker, type ViewUpdate, type WidgetType, gutter, gutterLineClass, gutterWidgetClass, lineNumberWidgetMarker, lineNumbers } from '@codemirror/view';

import type { MdLineNumbers } from './protocol';

class NumberTextMarker extends GutterMarker {
  constructor(readonly text: string) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof NumberTextMarker && other.text === this.text;
  }

  override toDOM(): Node {
    return document.createTextNode(this.text);
  }
}

class CaretLineMarker extends GutterMarker {
  override elementClass = 'cm-activeLineGutter';
}

const caretLineMarker = new CaretLineMarker();

function caretLine(state: EditorState): number {
  return state.doc.lineAt(state.selection.main.head).number;
}

function caretLineClass(state: EditorState): RangeSet<GutterMarker> {
  return RangeSet.of(caretLineMarker.range(state.doc.lineAt(state.selection.main.head).from));
}

function caretWidgetClass(view: EditorView, _widget: WidgetType, block: BlockInfo): GutterMarker | null {
  const head = view.state.selection.main.head;
  return head >= block.from && head <= block.to ? caretLineMarker : null;
}

function absoluteWidgetMarker(view: EditorView, _widget: WidgetType, block: BlockInfo): GutterMarker | null {
  return new NumberTextMarker(String(view.state.doc.lineAt(block.from).number));
}

function relativeMarker(state: EditorState, from: number): NumberTextMarker {
  const line = state.doc.lineAt(from).number;
  const caret = caretLine(state);
  return new NumberTextMarker(String(line === caret ? line : Math.abs(line - caret)));
}

function relativeLineMarker(view: EditorView, line: BlockInfo, otherMarkers: readonly GutterMarker[]): GutterMarker | null {
  for (const marker of otherMarkers) {
    if (marker.toDOM) return null;
  }
  return relativeMarker(view.state, line.from);
}

function relativeWidgetMarker(view: EditorView, _widget: WidgetType, block: BlockInfo): GutterMarker | null {
  return relativeMarker(view.state, block.from);
}

function caretLineChanged(update: ViewUpdate): boolean {
  return update.selectionSet && caretLine(update.startState) !== caretLine(update.state);
}

/** The caret line shows its absolute number: the widest text is the line count. */
function widestMarker(view: EditorView): GutterMarker {
  return new NumberTextMarker(String(view.state.doc.lines));
}

function widestMarkerUpdate(spacer: GutterMarker, update: ViewUpdate): GutterMarker {
  const lines = String(update.state.doc.lines);
  return spacer instanceof NumberTextMarker && spacer.text.length === lines.length ? spacer : new NumberTextMarker(lines);
}

const lineNumbersSlot = new Compartment();
let currentMode: MdLineNumbers = 'off';

const OFF: Extension = [];
const caretClass: Extension = [gutterLineClass.compute(['selection'], caretLineClass), gutterWidgetClass.of(caretWidgetClass)];
const withGutterClass = EditorView.editorAttributes.of({ class: 'md-line-numbers' });
const absoluteNumbers: Extension = [lineNumbers(), lineNumberWidgetMarker.of(absoluteWidgetMarker), caretClass, withGutterClass];
const relativeNumbers: Extension = [
  gutter({
    class: 'cm-lineNumbers',
    lineMarker: relativeLineMarker,
    widgetMarker: relativeWidgetMarker,
    lineMarkerChange: caretLineChanged,
    initialSpacer: widestMarker,
    updateSpacer: widestMarkerUpdate,
  }),
  caretClass,
  withGutterClass,
];

function gutterFor(mode: MdLineNumbers): Extension {
  switch (mode) {
    case 'off':
      return OFF;
    case 'absolute':
      return absoluteNumbers;
    case 'relative':
      return relativeNumbers;
  }
}

/** Off in every state until `prepareLineNumbers` or `setLineNumbers`. */
export const lineNumbersExtension: Extension = lineNumbersSlot.of(OFF);

/** A document is shown (`setState`): it gets the current mode. */
export function prepareLineNumbers(state: EditorState): EditorState {
  return state.update({ effects: lineNumbersSlot.reconfigure(gutterFor(currentMode)) }).state;
}

export function setLineNumbers(view: EditorView, mode: MdLineNumbers): void {
  currentMode = mode;
  const wanted = gutterFor(mode);
  if (lineNumbersSlot.get(view.state) !== wanted) view.dispatch({ effects: lineNumbersSlot.reconfigure(wanted) });
}
