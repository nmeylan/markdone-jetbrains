/*
 * Format palette: a small toolbar above a non-empty selection in edit mode. Its buttons toggle a Markdown format on
 * every selected range, in one transaction (one IDE undo step).
 */
import { type ChangeSpec, EditorSelection, type EditorState, type Extension, Prec, type SelectionRange, StateEffect, StateField, type Transaction } from '@codemirror/state';
import { EditorView, type Tooltip, type TooltipView, showTooltip } from '@codemirror/view';

import { awaitingDoubleClick, startDoubleClickEdit } from './edit-mode';
import { type InlineFormat, toggleInline } from './markdown-format';

interface PaletteState {
  tooltip: Tooltip | null;
  /** A mouse button is down in the editor content: the palette waits for the end of the selection. */
  mouseSelecting: boolean;
  /** Escape hid the palette until the selection changes. */
  hidden: boolean;
}

interface InlineButton { format: InlineFormat; label: string; title: string; className: string }

const INLINE_BUTTONS: InlineButton[] = [
  { format: 'bold', label: 'B', title: 'Bold', className: 'md-format-bold' },
  { format: 'italic', label: 'I', title: 'Italic', className: 'md-format-italic' },
  { format: 'strikethrough', label: 'S', title: 'Strikethrough', className: 'md-format-strikethrough' },
  { format: 'code', label: '</>', title: 'Code', className: 'md-format-code' },
];

const hidePalette = StateEffect.define<null>();
const mouseSelecting = StateEffect.define<boolean>();

function paletteVisible(state: EditorState, mouseDown: boolean): boolean {
  return !state.selection.main.empty && !state.readOnly && !mouseDown;
}

function paletteTooltip(state: EditorState, mouseDown: boolean): Tooltip | null {
  if (!paletteVisible(state, mouseDown)) return null;
  const main = state.selection.main;
  return { pos: main.from, end: main.to, above: true, create: createPalette };
}

function paletteState(state: EditorState, previous: PaletteState, mouseDown: boolean, hidden: boolean): PaletteState {
  const tooltip = hidden ? null : paletteTooltip(state, mouseDown);
  if (tooltip === null && previous.tooltip === null && previous.mouseSelecting === mouseDown && previous.hidden === hidden) return previous;
  return { tooltip, mouseSelecting: mouseDown, hidden };
}

function updatePalette(value: PaletteState, tr: Transaction): PaletteState {
  if (!tr.selection && !tr.docChanged && tr.effects.length === 0 && !tr.reconfigured) return value;
  let mouseDown = value.mouseSelecting;
  let hidden = value.hidden && !tr.selection;
  for (const effect of tr.effects) {
    if (effect.is(hidePalette)) hidden = true;
    else if (effect.is(mouseSelecting)) mouseDown = effect.value;
  }
  return paletteState(tr.state, value, mouseDown, hidden);
}

const paletteField = StateField.define<PaletteState>({
  create: (state) => ({ tooltip: paletteTooltip(state, false), mouseSelecting: false, hidden: false }),
  update: updatePalette,
  provide: (field) => showTooltip.from(field, (value) => value.tooltip),
});

/** Runs `toggleInline` on the touched lines of `range` and maps its result to doc positions. */
function inlineRange(state: EditorState, range: SelectionRange, format: InlineFormat): { changes: ChangeSpec; range: SelectionRange } {
  const start = state.doc.lineAt(range.from).from;
  const end = state.doc.lineAt(range.to).to;
  const edit = toggleInline(state.sliceDoc(start, end), range.anchor - start, range.head - start, format);
  const changes: ChangeSpec[] = [];
  for (const change of edit.changes) changes.push({ from: change.from + start, to: change.to + start, insert: change.insert });
  return { changes, range: EditorSelection.range(edit.anchor + start, edit.head + start) };
}

/** In the double-click mode, starts the edit first: the gate drops every local change while waiting. */
function beginEdit(view: EditorView): void {
  const start = view.state.facet(startDoubleClickEdit);
  if (start !== null && view.state.facet(awaitingDoubleClick)) start(view);
}

function applyInline(view: EditorView, format: InlineFormat): void {
  beginEdit(view);
  const state = view.state;
  view.dispatch(state.changeByRange((range) => inlineRange(state, range, format)), { userEvent: 'input.format', scrollIntoView: true });
}

function keepEditorFocus(event: MouseEvent): void {
  event.preventDefault();
}

function inlineButton(view: EditorView, button: InlineButton): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `md-format-button ${button.className}`;
  element.textContent = button.label;
  element.title = button.title;
  element.addEventListener('mousedown', keepEditorFocus);
  element.addEventListener('click', () => applyInline(view, button.format));
  return element;
}

function createPalette(view: EditorView): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'md-format-palette';
  for (const button of INLINE_BUTTONS) dom.appendChild(inlineButton(view, button));
  return { dom };
}

/** Ends the mouse selection at the next mouseup anywhere in the page. */
class MouseUpListener implements EventListenerObject {
  constructor(private readonly view: EditorView) {}

  handleEvent(): void {
    document.removeEventListener('mouseup', this, true);
    this.view.dispatch({ effects: mouseSelecting.of(false) });
  }
}

function onMouseDown(_event: MouseEvent, view: EditorView): boolean {
  view.dispatch({ effects: mouseSelecting.of(true) });
  document.addEventListener('mouseup', new MouseUpListener(view), true);
  return false;
}

function onKeyDown(event: KeyboardEvent, view: EditorView): boolean {
  if (event.key === 'Escape' && view.state.field(paletteField).tooltip !== null) view.dispatch({ effects: hidePalette.of(null) });
  return false;
}

// Highest: the double-click edit's Escape handler consumes Escape; this one must see it first.
const paletteEvents = Prec.highest(EditorView.domEventHandlers({ mousedown: onMouseDown, keydown: onKeyDown }));

const paletteTheme = EditorView.theme({
  '.cm-tooltip.md-format-palette': {
    display: 'flex',
    gap: '2px',
    padding: '2px',
    backgroundColor: 'var(--md-panel-bg)',
    color: 'var(--md-panel-fg)',
    border: '1px solid var(--md-panel-border)',
    borderRadius: '6px',
    fontFamily: 'var(--md-panel-font)',
    fontSize: 'var(--md-panel-font-size)',
  },
  '.md-format-button': {
    minWidth: '26px',
    height: '24px',
    padding: '0 6px',
    border: 'none',
    borderRadius: '4px',
    background: 'none',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
  },
  '.md-format-button:hover': { backgroundColor: 'var(--md-panel-hover-bg)' },
  '.md-format-bold': { fontWeight: 'bold' },
  '.md-format-italic': { fontStyle: 'italic' },
  '.md-format-strikethrough': { textDecoration: 'line-through' },
  '.md-format-code': { fontFamily: 'var(--md-font-mono)' },
});

export const formatPalette: Extension = [paletteField, paletteTheme, paletteEvents];
