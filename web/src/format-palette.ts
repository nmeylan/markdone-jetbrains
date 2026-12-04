/*
 * Format palette: a small toolbar above a non-empty selection in edit mode. Its buttons toggle a Markdown format on
 * every selected range, or set a header or list prefix on every selected line, in one transaction (one IDE undo step).
 */
import { type ChangeSpec, EditorSelection, type EditorState, type Extension, type Line, Prec, type SelectionRange, StateEffect, StateField, type Transaction } from '@codemirror/state';
import { EditorView, type Tooltip, type TooltipView, type ViewUpdate, showTooltip } from '@codemirror/view';

import { awaitingDoubleClick, startDoubleClickEdit } from './edit-mode';
import { cellEditorOpen, htmlEnabled } from './live-preview';
import { type FormatEdit, type InlineFormat, insertLink, setColor, toggleInline } from './markdown-format';

interface PaletteState {
  tooltip: Tooltip | null;
  /** A mouse button is down in the editor content: the palette waits for the end of the selection. */
  mouseSelecting: boolean;
  /** Escape hid the palette until the selection changes. */
  hidden: boolean;
}

export type RangeFormat = InlineFormat | 'link';

type ListKind = 'bullet' | 'numbered' | 'task';

/** Receives the clicks of the inline buttons and of the color control. */
export interface InlineFormatter {
  format(format: RangeFormat): void;
  color(color: string): void;
  /** Gives the focus back to the text after the color panel closes. */
  focus(): void;
}

interface InlineButton { format: RangeFormat; label: string; title: string; className: string }

interface ListButton { kind: ListKind; label: string; title: string }

/** A list marker of a line: `from..to` are doc positions, after the indentation. */
interface ListPrefix { kind: ListKind; from: number; to: number }

const INLINE_BUTTONS: InlineButton[] = [
  { format: 'bold', label: 'B', title: 'Bold', className: 'md-format-bold' },
  { format: 'italic', label: 'I', title: 'Italic', className: 'md-format-italic' },
  { format: 'strikethrough', label: 'S', title: 'Strikethrough', className: 'md-format-strikethrough' },
  { format: 'code', label: '</>', title: 'Code', className: 'md-format-code' },
  { format: 'link', label: '[]()', title: 'Link', className: 'md-format-link' },
];

const LIST_BUTTONS: ListButton[] = [
  { kind: 'bullet', label: '\u2022', title: 'Bullet list' },
  { kind: 'numbered', label: '1.', title: 'Numbered list' },
  { kind: 'task', label: '[ ]', title: 'Task list' },
];

const MAX_HEADING_LEVEL = 6;

const QUOTE_PREFIX = /^(?:[ \t]*>[ \t]?)*/;
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)]) (?:\[[ xX]\] )?/;
const HEADING_PREFIX = /^#{1,6}[ \t]+/;
const LIST_PREFIX = /^([ \t]*)(?:([-*+] \[[ xX]\] )|([-*+] )|(\d+[.)] ))/;
const HEX_INPUT = /^#?[0-9a-fA-F]{6}$/;

const hidePalette = StateEffect.define<null>();
const mouseSelecting = StateEffect.define<boolean>();

/** The `formatPalette` setting: off, no palette shows (main editor and cell editor). */
let paletteEnabled = true;

/** A change of the `formatPalette` setting: the palettes show or hide without a selection change. */
export const formatPaletteToggled = StateEffect.define<null>();

/** Returns true when the value changed. */
export function setFormatPaletteEnabled(enabled: boolean): boolean {
  if (enabled === paletteEnabled) return false;
  paletteEnabled = enabled;
  return true;
}

export function formatPaletteEnabled(): boolean {
  return paletteEnabled;
}

function paletteVisible(state: EditorState, mouseDown: boolean): boolean {
  return paletteEnabled && !state.selection.main.empty && !state.readOnly && !mouseDown && !cellEditorOpen(state);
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

export function rangeEdit(text: string, anchor: number, head: number, format: RangeFormat): FormatEdit {
  if (format === 'link') return insertLink(text, anchor, head);
  return toggleInline(text, anchor, head, format);
}

/** Maps an edit of the touched lines, which start at doc position `start`, to doc positions. */
function docEdit(edit: FormatEdit, start: number): { changes: ChangeSpec; range: SelectionRange } {
  const changes: ChangeSpec[] = [];
  for (const change of edit.changes) changes.push({ from: change.from + start, to: change.to + start, insert: change.insert });
  return { changes, range: EditorSelection.range(edit.anchor + start, edit.head + start) };
}

/** Runs the format on the touched lines of `range`. */
function formatRange(state: EditorState, range: SelectionRange, format: RangeFormat): { changes: ChangeSpec; range: SelectionRange } {
  const start = state.doc.lineAt(range.from).from;
  const end = state.doc.lineAt(range.to).to;
  return docEdit(rangeEdit(state.sliceDoc(start, end), range.anchor - start, range.head - start, format), start);
}

function colorRange(state: EditorState, range: SelectionRange, color: string): { changes: ChangeSpec; range: SelectionRange } {
  const start = state.doc.lineAt(range.from).from;
  const end = state.doc.lineAt(range.to).to;
  return docEdit(setColor(state.sliceDoc(start, end), range.anchor - start, range.head - start, color), start);
}

/** In the double-click mode, starts the edit first: the gate drops every local change while waiting. */
function beginEdit(view: EditorView): void {
  const start = view.state.facet(startDoubleClickEdit);
  if (start !== null && view.state.facet(awaitingDoubleClick)) start(view);
}

function applyFormat(view: EditorView, format: RangeFormat): void {
  beginEdit(view);
  const state = view.state;
  view.dispatch(state.changeByRange((range) => formatRange(state, range, format)), { userEvent: 'input.format', scrollIntoView: true });
}

function applyColor(view: EditorView, color: string): void {
  beginEdit(view);
  const state = view.state;
  view.dispatch(state.changeByRange((range) => colorRange(state, range, color)), { userEvent: 'input.format', scrollIntoView: true });
  view.focus();
}

/** A span renders only with raw HTML on and with both tags on one line. */
function colorVisible(state: EditorState): boolean {
  if (!htmlEnabled()) return false;
  for (const range of state.selection.ranges) {
    if (state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number) return false;
  }
  return true;
}

function isBlank(line: Line): boolean {
  return line.text.trim() === '';
}

/** The last line of `range`, without a last line that the range reaches only at its start. */
function lastLineOf(state: EditorState, range: SelectionRange): number {
  const last = state.doc.lineAt(range.to);
  return last.from === range.to && range.to > range.from ? last.number - 1 : last.number;
}

/** The numbers of the non-blank lines that a range touches, sorted and unique. */
function selectedLines(state: EditorState): number[] {
  const lines: number[] = [];
  for (const range of state.selection.ranges) {
    const last = lastLineOf(state, range);
    for (let number = state.doc.lineAt(range.from).number; number <= last; number++) {
      if (!isBlank(state.doc.line(number))) lines.push(number);
    }
  }
  lines.sort(compareNumbers);
  let unique = 0;
  for (const number of lines) {
    if (unique === 0 || lines[unique - 1] !== number) lines[unique++] = number;
  }
  lines.length = unique;
  return lines;
}

function compareNumbers(left: number, right: number): number {
  return left - right;
}

/** The first non-blank line of the main range, or null. */
function firstSelectedLine(state: EditorState): Line | null {
  const main = state.selection.main;
  const last = lastLineOf(state, main);
  for (let number = state.doc.lineAt(main.from).number; number <= last; number++) {
    const line = state.doc.line(number);
    if (!isBlank(line)) return line;
  }
  return null;
}

/** The offset in the line text after the `>` prefixes. */
function quoteEnd(text: string): number {
  return QUOTE_PREFIX.exec(text)?.[0].length ?? 0;
}

/** The offset in the line text where a heading prefix starts: after the `>` prefixes and one list marker. */
function headingStart(text: string): number {
  const quote = quoteEnd(text);
  const marker = LIST_MARKER.exec(text.slice(quote));
  return marker === null ? quote : quote + marker[0].length;
}

function headingLevel(line: Line): number {
  const prefix = HEADING_PREFIX.exec(line.text.slice(headingStart(line.text)));
  return prefix === null ? 0 : prefix[0].trimEnd().length;
}

/** Sets the heading level on every selected line; level 0 (Paragraph) removes the prefix. */
function setHeading(view: EditorView, level: number): void {
  beginEdit(view);
  const state = view.state;
  const changes: ChangeSpec[] = [];
  const insert = level === 0 ? '' : `${'#'.repeat(level)} `;
  for (const lineNumber of selectedLines(state)) {
    const line = state.doc.line(lineNumber);
    const start = headingStart(line.text);
    const prefix = HEADING_PREFIX.exec(line.text.slice(start));
    const length = prefix === null ? 0 : prefix[0].length;
    if (length === 0 && level === 0) continue;
    changes.push({ from: line.from + start, to: line.from + start + length, insert });
  }
  view.dispatch({ changes, userEvent: 'input.format', scrollIntoView: true });
}

function listKind(match: RegExpExecArray): ListKind {
  if (match[2] !== undefined) return 'task';
  if (match[3] !== undefined) return 'bullet';
  return 'numbered';
}

/** The list marker of the line after its `>` prefixes and indentation, or null. */
function listPrefix(line: Line): ListPrefix | null {
  const quote = quoteEnd(line.text);
  const match = LIST_PREFIX.exec(line.text.slice(quote));
  if (match === null) return null;
  const from = line.from + quote + (match[1]?.length ?? 0);
  return { kind: listKind(match), from, to: line.from + quote + match[0].length };
}

/** The doc position after the `>` prefixes and the indentation of a line without a list marker. */
function listStart(line: Line): number {
  let offset = quoteEnd(line.text);
  while (line.text[offset] === ' ' || line.text[offset] === '\t') offset++;
  return line.from + offset;
}

function everyLineHasKind(state: EditorState, lines: number[], kind: ListKind): boolean {
  for (const lineNumber of lines) {
    if (listPrefix(state.doc.line(lineNumber))?.kind !== kind) return false;
  }
  return true;
}

function listMarker(kind: ListKind, number: number): string {
  if (kind === 'bullet') return '- ';
  if (kind === 'task') return '- [ ] ';
  return `${number}. `;
}

/** Removes the list kind when every selected line has it, else sets it on every selected line. */
function toggleList(view: EditorView, kind: ListKind): void {
  beginEdit(view);
  const state = view.state;
  const lines = selectedLines(state);
  const remove = everyLineHasKind(state, lines, kind);
  const changes: ChangeSpec[] = [];
  let number = 1;
  for (const lineNumber of lines) {
    const line = state.doc.line(lineNumber);
    const prefix = listPrefix(line);
    if (remove) {
      if (prefix !== null) changes.push({ from: prefix.from, to: prefix.to, insert: '' });
      continue;
    }
    // A bullet or task line of the same kind keeps its marker (and its check state).
    if (prefix?.kind !== kind || kind === 'numbered') {
      if (prefix === null) changes.push({ from: listStart(line), insert: listMarker(kind, number) });
      else changes.push({ from: prefix.from, to: prefix.to, insert: listMarker(kind, number) });
    }
    number++;
  }
  view.dispatch({ changes, userEvent: 'input.format', scrollIntoView: true });
}

export function keepEditorFocus(event: MouseEvent): void {
  event.preventDefault();
}

function inlineButton(formatter: InlineFormatter, button: InlineButton): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `md-format-button ${button.className}`;
  element.textContent = button.label;
  element.title = button.title;
  element.addEventListener('mousedown', keepEditorFocus);
  element.addEventListener('click', () => formatter.format(button.format));
  return element;
}

/** Appends the Bold, Italic, Strikethrough, Code and Link buttons to `parent`. */
export function appendInlineButtons(parent: HTMLElement, formatter: InlineFormatter): void {
  for (const button of INLINE_BUTTONS) parent.appendChild(inlineButton(formatter, button));
}

/** The Color button and its panel: a native color input that fills a hex field, applied by OK or Enter. */
export class ColorControl {
  readonly dom: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly colorInput: HTMLInputElement;
  private readonly hexInput: HTMLInputElement;

  constructor(private readonly formatter: InlineFormatter) {
    this.dom = document.createElement('div');
    this.dom.className = 'md-format-color';
    const colorButton = document.createElement('button');
    colorButton.type = 'button';
    colorButton.className = 'md-format-button md-format-color-button';
    colorButton.textContent = 'A';
    colorButton.title = 'Color';
    colorButton.addEventListener('mousedown', keepEditorFocus);
    colorButton.addEventListener('click', () => this.togglePanel());
    this.panel = document.createElement('div');
    this.panel.className = 'md-format-color-panel';
    this.panel.hidden = true;
    this.colorInput = document.createElement('input');
    this.colorInput.type = 'color';
    this.colorInput.addEventListener('input', () => this.fillHex());
    this.colorInput.addEventListener('change', () => this.fillHex());
    this.hexInput = document.createElement('input');
    this.hexInput.type = 'text';
    this.hexInput.className = 'md-format-hex';
    this.hexInput.placeholder = '#rrggbb';
    this.hexInput.maxLength = 7;
    this.hexInput.addEventListener('keydown', (event) => this.onHexKey(event));
    const okButton = document.createElement('button');
    okButton.type = 'button';
    okButton.className = 'md-format-button md-format-color-ok';
    okButton.textContent = 'OK';
    okButton.title = 'Apply color';
    okButton.addEventListener('mousedown', keepEditorFocus);
    okButton.addEventListener('click', () => this.applyHex());
    this.panel.append(this.colorInput, this.hexInput, okButton);
    this.dom.append(colorButton, this.panel);
  }

  closePanel(): void {
    this.panel.hidden = true;
  }

  private togglePanel(): void {
    this.panel.hidden = !this.panel.hidden;
  }

  private onHexKey(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.applyHex();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.panel.hidden = true;
      this.formatter.focus();
    }
  }

  private fillHex(): void {
    this.hexInput.value = this.colorInput.value;
  }

  private applyHex(): void {
    const value = this.hexInput.value.trim();
    if (HEX_INPUT.test(value)) this.apply(value.startsWith('#') ? value.toLowerCase() : `#${value.toLowerCase()}`);
  }

  private apply(color: string): void {
    this.panel.hidden = true;
    this.formatter.color(color);
  }
}

function listButton(view: EditorView, button: ListButton): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `md-format-button md-format-${button.kind}`;
  element.textContent = button.label;
  element.title = button.title;
  element.addEventListener('mousedown', keepEditorFocus);
  element.addEventListener('click', () => toggleList(view, button.kind));
  return element;
}

function headingLabel(level: number): string {
  return level === 0 ? 'Paragraph' : `H${level}`;
}

/** The palette DOM: the header dropdown label follows the first selected line of the main range. */
class PaletteView implements TooltipView, InlineFormatter {
  readonly dom: HTMLElement;
  private readonly headerButton: HTMLButtonElement;
  private readonly headerMenu: HTMLElement;
  private readonly colorControl: ColorControl;

  constructor(private readonly view: EditorView) {
    this.dom = document.createElement('div');
    this.dom.className = 'md-format-palette';
    const header = document.createElement('div');
    header.className = 'md-format-header';
    this.headerButton = document.createElement('button');
    this.headerButton.type = 'button';
    this.headerButton.className = 'md-format-button md-format-header-button';
    this.headerButton.title = 'Header';
    this.headerButton.addEventListener('mousedown', keepEditorFocus);
    this.headerButton.addEventListener('click', this);
    this.headerMenu = document.createElement('div');
    this.headerMenu.className = 'md-format-header-menu';
    this.headerMenu.hidden = true;
    for (let level = 0; level <= MAX_HEADING_LEVEL; level++) this.headerMenu.appendChild(this.headerItem(level));
    header.append(this.headerButton, this.headerMenu);
    this.dom.appendChild(header);
    appendInlineButtons(this.dom, this);
    for (const button of LIST_BUTTONS) this.dom.appendChild(listButton(view, button));
    this.colorControl = new ColorControl(this);
    this.dom.appendChild(this.colorControl.dom);
    this.updateHeaderLabel(view.state);
    this.colorControl.dom.hidden = !colorVisible(view.state);
  }

  /** Opens or closes the header menu. */
  handleEvent(): void {
    this.headerMenu.hidden = !this.headerMenu.hidden;
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.selectionSet) this.updateHeaderLabel(update.state);
    // Read on each update: a settings message changes `html` with a refresh transaction only.
    const hidden = !colorVisible(update.state);
    if (this.colorControl.dom.hidden !== hidden) this.colorControl.dom.hidden = hidden;
  }

  format(format: RangeFormat): void {
    applyFormat(this.view, format);
  }

  color(color: string): void {
    applyColor(this.view, color);
  }

  focus(): void {
    this.view.focus();
  }

  private headerItem(level: number): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'md-format-header-item';
    element.textContent = headingLabel(level);
    element.addEventListener('mousedown', keepEditorFocus);
    element.addEventListener('click', () => this.chooseHeading(level));
    return element;
  }

  private chooseHeading(level: number): void {
    this.headerMenu.hidden = true;
    setHeading(this.view, level);
  }

  private updateHeaderLabel(state: EditorState): void {
    const line = firstSelectedLine(state);
    this.headerButton.textContent = headingLabel(line === null ? 0 : headingLevel(line));
  }
}

function createPalette(view: EditorView): TooltipView {
  return new PaletteView(view);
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
  '.cm-tooltip.md-format-palette, .md-cell-format-palette': {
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
  // The cell editor's palette: above the top of its field, which sets `left` and `top`.
  '.md-cell-format-palette': { position: 'absolute', zIndex: '500', transform: 'translateY(calc(-100% - 4px))' },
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
  '.md-format-button:hover, .md-format-header-item:hover': { backgroundColor: 'var(--md-panel-hover-bg)' },
  '.md-format-header': { position: 'relative' },
  '.md-format-header-menu': {
    position: 'absolute',
    top: '100%',
    left: '0',
    display: 'flex',
    flexDirection: 'column',
    padding: '2px',
    backgroundColor: 'var(--md-panel-bg)',
    border: '1px solid var(--md-panel-border)',
    borderRadius: '6px',
  },
  '.md-format-header-menu[hidden], .md-format-color[hidden], .md-format-color-panel[hidden], .md-cell-format-palette[hidden]': { display: 'none' },
  '.md-format-color': { position: 'relative' },
  '.md-format-color-button': { textDecoration: 'underline' },
  '.md-format-color-panel': {
    position: 'absolute',
    top: '100%',
    right: '0',
    display: 'flex',
    gap: '4px',
    padding: '4px',
    backgroundColor: 'var(--md-panel-bg)',
    border: '1px solid var(--md-panel-border)',
    borderRadius: '6px',
  },
  '.md-format-hex': {
    width: '72px',
    backgroundColor: 'var(--md-panel-bg)',
    color: 'inherit',
    border: '1px solid var(--md-panel-border)',
    borderRadius: '4px',
    font: 'inherit',
  },
  '.md-format-header-item': {
    padding: '2px 8px',
    border: 'none',
    borderRadius: '4px',
    background: 'none',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  },
  '.md-format-bold': { fontWeight: 'bold' },
  '.md-format-italic': { fontStyle: 'italic' },
  '.md-format-strikethrough': { textDecoration: 'line-through' },
  '.md-format-code': { fontFamily: 'var(--md-font-mono)' },
});

export const formatPalette: Extension = [paletteField, paletteTheme, paletteEvents];
