/*
 * Live-preview decorations.
 *
 * Rule: the work per update is proportional to the visible range, not to the document.
 * - Inline and line decorations: a ViewPlugin that walks the syntax tree only inside
 *   `view.visibleRanges`.
 * - Block widgets (tables, `$$` math, Mermaid fences, draw.io references, HTML blocks; block widgets that replace line breaks must
 *   come from a StateField): the field decorates only a window = viewport (sent by a small
 *   ViewPlugin through an effect) plus a margin, plus a margin around the main selection head (so
 *   a jump is covered at once).
 * - Heavy blocks (src/heavy/): inline math widgets and code highlighting marks (highlight.js)
 *   come from the visible-range plugin. KaTeX, Mermaid, highlight.js and the HTML sanitizer are lazy chunks, loaded
 *   when the first widget or code block of their kind is drawn.
 *
 * Reveal rule: a line is active when the caret or a selection range touches it. On active
 * lines every Markdown marker is visible (class `md-marker`); on other lines markers are hidden or
 * replaced by widgets. A block widget shows its source when the caret or the selection is inside it.
 *
 * Stable classes (docs/css.md): md-h1..6, md-strong, md-em, md-strike, md-code,
 * md-link, md-marker, md-quote, md-codeblock[data-lang], md-hr, md-bullet, md-list-number,
 * md-task, md-table, md-img, md-frontmatter, md-footnote, md-html, md-html-source, md-html-<tag>,
 * md-html-anchor, md-math,
 * md-math-block, md-mermaid, md-mermaid-error, md-drawio, md-drawio-header, md-drawio-body, md-drawio-frame,
 * md-drawio-message, md-drawio-error, md-drawio-pending, hljs-*.
 */
import { syntaxTree } from '@codemirror/language';
import { Annotation, type EditorState, type Extension, Facet, type Range, StateEffect, type StateEffectType, StateField, type Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';

import { awaitingDoubleClick, endDoubleClickEdit, startDoubleClickEdit } from './edit-mode';
import { ColorControl, type InlineFormatter, type RangeFormat, appendInlineButtons, formatPaletteEnabled, formatPaletteToggled, keepEditorFocus, rangeEdit } from './format-palette';
import { type FormatEdit, setColor } from './markdown-format';
import { docIdFacet } from './controller';
import { DEFAULT_PATTERN, type DrawioRef, parseDrawioRef } from './drawio-ref';
import { Lru, hash53, heavyStats, keyOf, lazy } from './heavy/cache';
import { CodeHighlighter, type LineRange, hljsName } from './heavy/highlight';
import { type ImageSource, resolveImage } from './images';
import { type InlineHtml, inlineHtmlOf } from './html-tags';
import { pathExists, pathsChanged } from './paths';
import { commitExists, commitsChanged } from './commits';
import { isWrapInput } from './wrap-selection';
import { notePrefixEnd, noteRangesEnabled, noteStartingAt, notesField, notesListEnabled } from './notes';
import type { Command } from './protocol';
import { type CellModel, type RowModel, type Segment, type TableButtonKind, type TableModel, cellAt, endsWithEscape, escapeCellPipes, tableActionFor, tableModel } from './table-model';

/** Counters for tests: work per build must not grow with the document. */
export const stats = {
  builds: 0,
  lastBuildNodes: 0,
  maxBuildNodes: 0,
  tableBuilds: 0,
  lastTableNodes: 0,
  maxTableNodes: 0,
};

export function resetStats(): void {
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}

/** True when a selection range touches [from, to] (tables: caret or selection inside the block). */
function touches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

/** Active lines as sorted [from, to] position ranges of whole lines. */
function activeLines(state: EditorState): [number, number][] {
  const out: [number, number][] = [];
  for (const r of state.selection.ranges) {
    const from = state.doc.lineAt(r.from).from;
    const to = state.doc.lineAt(r.to).to;
    const last = out[out.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

class Reveal {
  readonly lines: [number, number][];
  constructor(readonly state: EditorState) {
    this.lines = activeLines(state);
  }
  /** True when the line of `pos` is active. */
  at(pos: number): boolean {
    for (const [from, to] of this.lines) if (pos >= from && pos <= to) return true;
    return false;
  }
}

class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'md-bullet';
    span.textContent = '•';
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked;
  }
  toDOM(): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'md-task';
    box.checked = this.checked;
    return box;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class HrWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'md-hr';
    return span;
  }
}

/** `<br>` in a paragraph or heading: a line break. */
class HtmlBrWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.appendChild(document.createElement('br'));
    return span;
  }
}

/** Empty `<a id>`/`<a name>`: a small anchor icon (CSS). */
class HtmlAnchorWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'md-html-anchor';
    return span;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly source: ImageSource,
    readonly alt: string,
  ) {
    super();
  }
  override eq(other: ImageWidget): boolean {
    const a = this.source;
    const b = other.source;
    return other.alt === this.alt && a.kind === b.kind && (a.kind === 'url' ? a.url === (b as typeof a).url : a.text === (b as typeof a).text);
  }
  toDOM(view: EditorView): HTMLElement {
    if (this.source.kind === 'placeholder') {
      // Remote image while remote images are off, or a source we do not load: the URL as text.
      const span = document.createElement('span');
      span.className = 'md-img md-img-placeholder';
      span.textContent = this.source.text;
      span.title = this.alt;
      return span;
    }
    const img = document.createElement('img');
    img.className = 'md-img';
    img.alt = this.alt;
    img.loading = 'lazy';
    img.decoding = 'async';
    // The line height changes when the image (or the broken-image box) arrives.
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('error', () => view.requestMeasure());
    img.src = this.source.url;
    return img;
  }
}

/** Resolved image sources by (docId, src, remote images), bounded. */
const imageCache = new Map<string, ImageSource>();
let remoteImages = false;

function imageSource(docId: string, src: string): ImageSource {
  const key = `${remoteImages ? 1 : 0}${docId}\n${src}`;
  let out = imageCache.get(key);
  if (!out) {
    out = resolveImage(src, docId, remoteImages);
    if (imageCache.size >= 512) imageCache.delete(imageCache.keys().next().value as string);
    imageCache.set(key, out);
  }
  return out;
}

/** Effect that makes the decorations rebuild (settings or theme change). */
export const refresh = StateEffect.define<null>();

/**
 * Feature toggles (`settings`). Off: the construct shows as source, like a construct the page
 * does not render (math: the `$` markers as `md-marker`; Mermaid: a code block; code: no
 * highlighting), and its lazy chunk is not loaded.
 */
const features = { math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, html: true };

/** True when raw HTML renders (setting `html`). */
export function htmlEnabled(): boolean {
  return features.html;
}

/** Template of the `drawio:` line (`settings.drawioPattern`). */
let drawioPattern = DEFAULT_PATTERN;

/**
 * Increases on each change of the render settings. The block field keeps the value it was built
 * with; a state built with an older value (a document activated later) is rebuilt.
 */
let generation = 0;

export interface RenderSettings {
  remoteImages: boolean;
  math: boolean;
  mermaid: boolean;
  highlight: boolean;
  /** Off: a single line feed inside a paragraph shows as a space (the lines flow together). */
  softBreaks: boolean;
  /** Off: a draw.io reference shows as normal Markdown. */
  drawio: boolean;
  /** Template of the `drawio:` line, e.g. `drawio:{path}#{page}`. */
  drawioPattern: string;
  /** Off: raw HTML (blocks and inline) shows as source. */
  html: boolean;
}

/**
 * `settings`: sets remote images and the feature toggles. True when something changed; the caller
 * then dispatches `refresh` (with the scroll restore of the look change). Other states are rebuilt
 * before they are shown (`withCurrentSettings`).
 */
export function setRenderSettings(s: RenderSettings): boolean {
  if (
    s.remoteImages === remoteImages &&
    s.math === features.math &&
    s.mermaid === features.mermaid &&
    s.highlight === features.highlight &&
    s.softBreaks === features.softBreaks &&
    s.drawio === features.drawio &&
    s.drawioPattern === drawioPattern &&
    s.html === features.html
  ) {
    return false;
  }
  remoteImages = s.remoteImages;
  features.math = s.math;
  features.mermaid = s.mermaid;
  features.highlight = s.highlight;
  features.softBreaks = s.softBreaks;
  features.drawio = s.drawio;
  drawioPattern = s.drawioPattern;
  features.html = s.html;
  generation++;
  return true;
}

/** File versions by (docId, path): `fileChanged` increases one, so widgets built later fetch the file again. */
const drawioVersions = new Map<string, number>();

const drawioKey = (docId: string, path: string): string => `${docId}\n${path}`;

/** `fileChanged`: the draw.io file changed. True when a widget may show it (dispatch `refresh`). */
export function drawioFileChanged(docId: string, path: string): boolean {
  const key = drawioKey(docId, path);
  drawioVersions.set(key, (drawioVersions.get(key) ?? 0) + 1);
  generation++;
  return features.drawio;
}

/** `theme {dark}`: Mermaid diagrams are drawn again with the matching Mermaid theme. True when it changed (dispatch `refresh`). */
export function setDarkTheme(dark: boolean): boolean {
  if (dark === darkTheme) return false;
  darkTheme = dark;
  generation++;
  return true;
}

let tableCellPopupOn = true;

/** Returns true when the value changed. */
export function setTableCellPopupEnabled(enabled: boolean): boolean {
  if (enabled === tableCellPopupOn) return false;
  tableCellPopupOn = enabled;
  return true;
}

export function tableCellPopupEnabled(): boolean {
  return tableCellPopupOn;
}

/** `true` when the browser selection is not empty and both its ends are in the same rendered table. */
export function hasTableSelection(): boolean {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) return false;
  const wrapOf = (n: Node): Element | null => (n instanceof Element ? n : n.parentElement)?.closest('.md-table-wrap') ?? null;
  const wrap = wrapOf(sel.anchorNode);
  return wrap !== null && wrap === wrapOf(sel.focusNode);
}

/** Class of the hover buttons of the table widget (data-kind, data-index). */
const TABLE_BUTTON = 'md-table-btn';

/** Class of the cell editor's text field. */
const CELL_EDITOR = 'md-table-cell-editor';
const CELL_PALETTE = 'md-cell-format-palette';
/** Class of the cell popup: the larger text field of a table cell and its OK button. */
const CELL_POPUP = 'md-cell-popup';

/** Class of the hidden cell content under the cell editor: it keeps the cell size while the editor is open. */
const CELL_HIDDEN = 'md-table-cell-hidden';

/** Class suffix of a table hover button: its glyph and color. */
function buttonClass(kind: TableButtonKind): string {
  if (kind === 'sort' || kind === 'source') return kind;
  return kind.startsWith('add') ? 'add' : 'remove';
}

/** Class of a resize handle on the right border of a header cell (data-col). */
const RESIZE_HANDLE = 'md-table-resize';

/** Width of a resized column on one cell; `null` = the stylesheet width. Inline styles win over the cell minimum width. */
function applyCellWidth(cell: HTMLElement, width: number | null): void {
  const value = width === null ? '' : `${width}px`;
  cell.style.width = value;
  cell.style.minWidth = value;
  cell.style.maxWidth = value;
  cell.classList.toggle('md-table-resized', width !== null);
}

/** Class of the column whose resize handle is under the pointer or dragged: its right border is highlighted. */
const RESIZE_COLUMN = 'md-table-resize-column';

/** Adds or removes `className` on every cell of `column`. */
function toggleColumnClass(table: HTMLTableElement, column: number, className: string, on: boolean): void {
  for (const row of table.rows) row.cells[column]?.classList.toggle(className, on);
}

/** Width of every cell of `column`. */
function applyColumnWidth(table: HTMLTableElement, column: number, width: number | null): void {
  for (const row of table.rows) {
    const cell = row.cells[column];
    if (cell) applyCellWidth(cell, width);
  }
}

/** The resize handle of header cell `column`: a drag on it resizes the column. */
function resizeHandle(view: EditorView, column: number): HTMLElement {
  const handle = document.createElement('span');
  handle.className = RESIZE_HANDLE;
  handle.dataset['col'] = String(column);
  handle.title = 'Drag to resize the column';
  handle.addEventListener('pointerdown', (event) => startColumnResize(view, handle, event));
  handle.addEventListener('pointerenter', () => highlightResizeColumn(handle, true));
  handle.addEventListener('pointerleave', () => highlightResizeColumn(handle, handle.classList.contains(RESIZING)));
  return handle;
}

/** Class of a resize handle while it is dragged. */
const RESIZING = 'md-table-resizing';

function highlightResizeColumn(handle: HTMLElement, on: boolean): void {
  const table = handle.closest<HTMLTableElement>('table');
  if (table) toggleColumnClass(table, Number(handle.dataset['col']), RESIZE_COLUMN, on);
}

/** Class of the grip of a header cell: shows that a drag on the header moves the column. */
const GRIP = 'md-table-grip';

function grip(): HTMLElement {
  const element = document.createElement('span');
  element.className = GRIP;
  element.title = 'Drag to move the column';
  return element;
}

/** The cell of a table widget that holds the cell editor, and the `cellEdit` version its value was read at. */
interface EditingCell {
  row: number;
  column: number;
  version: number;
}

function sameEditing(a: EditingCell | null, b: EditingCell | null): boolean {
  return a === b || (a !== null && b !== null && a.row === b.row && a.column === b.column && a.version === b.version);
}

function editingAt(editing: EditingCell | null, row: number, column: number): boolean {
  return editing !== null && editing.row === row && editing.column === column;
}

/** DOM of one rendered piece of cell text. */
function segmentNode(segment: Segment, docId: string): Node {
  if ('br' in segment) return document.createElement('br');
  if (!segment.cls && segment.style === undefined) return document.createTextNode(segment.text);
  const span = document.createElement('span');
  span.className = segment.cls;
  if (segment.style !== undefined) span.style.cssText = segment.style;
  span.textContent = segment.text;
  // Path and commit code: `md-path`/`md-commit` once the IDE said it exists (`codeLinksPlugin` updates it later).
  if (segment.cls.split(' ').includes('md-code')) {
    const path = codePath(segment.text);
    const hash = path ? null : codeCommit(segment.text);
    if (path) {
      span.dataset['path'] = path;
      if (pathExists(docId, path)) span.classList.add('md-path');
    } else if (hash) {
      span.dataset['commit'] = hash;
      if (commitExists(docId, hash)) span.classList.add('md-commit');
    }
  }
  return span;
}

/** Puts the rendered content of `cell` in `td`, before its hover buttons. */
function fillCell(td: HTMLElement, cell: CellModel, docId: string): void {
  const before = td.querySelector(`:scope > .${TABLE_BUTTON}`);
  for (const segment of cell.segments) td.insertBefore(segmentNode(segment, docId), before);
}

/** Removes the content of `td` (its text or the cell editor), not its hover buttons. */
function clearCell(td: HTMLElement): void {
  for (let node = td.firstChild; node && !(node instanceof HTMLElement && node.classList.contains(TABLE_BUTTON)); node = td.firstChild) node.remove();
}

/** The cell editor's field over the content of `td`; the content stays, hidden, so the table layout does not change. */
function putCellField(view: EditorView, td: HTMLElement): void {
  const hidden = document.createElement('span');
  hidden.className = CELL_HIDDEN;
  for (let node = td.firstChild; node && !(node instanceof HTMLElement && node.classList.contains(TABLE_BUTTON)); node = td.firstChild) hidden.appendChild(node);
  td.insertBefore(hidden, td.firstChild);
  td.insertBefore(cellField(view), hidden);
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly model: TableModel,
    readonly html: boolean,
    readonly editing: EditingCell | null,
    /** Width of each column in px (`null` = not resized), or null when no column is resized. */
    readonly widths: readonly (number | null)[] | null,
  ) {
    super();
  }
  override eq(other: TableWidget): boolean {
    return other.source === this.source && other.html === this.html && sameEditing(other.editing, this.editing) && other.widths === this.widths;
  }
  override get estimatedHeight(): number {
    // Default theme: ~31.4 px per row + the wrapper padding.
    return Math.round(this.model.rows.length * 31.4 + 33);
  }
  toDOM(view: EditorView): HTMLElement {
    const { model } = this;
    const docId = view.state.facet(docIdFacet);
    const rows = model.rows.length;
    const columns = model.columns;
    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap';
    // A click focuses the wrap, so the editor leaves the selection inside the table alone (it can then be selected and copied).
    wrap.tabIndex = -1;
    wrap.dataset['length'] = String(this.source.length);
    wrap.dataset['rows'] = String(rows);
    wrap.dataset['columns'] = String(columns);
    const table = document.createElement('table');
    table.className = 'md-table';
    // The "+"/"×" glyphs come from CSS (::before), so a cell's text is only its content.
    const button = (kind: TableButtonKind, index: number, title: string, place: string): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.className = `${TABLE_BUTTON} md-table-${buttonClass(kind)} md-table-${place}`;
      b.dataset['kind'] = kind;
      b.dataset['index'] = String(index);
      b.title = title;
      b.setAttribute('aria-label', title);
      return b;
    };
    model.rows.forEach((row, r) => {
      const parent = r === 0 ? table.createTHead() : (table.tBodies[0] ?? table.createTBody());
      const tr = parent.insertRow();
      row.cells.forEach((cell, c) => {
        const td = document.createElement(r === 0 ? 'th' : 'td');
        td.dataset['row'] = String(r);
        td.dataset['col'] = String(c);
        td.dataset['pos'] = String(cell.pos);
        const align = model.aligns[c];
        if (align) td.style.textAlign = align;
        const width = this.widths?.[c] ?? null;
        if (width !== null) applyCellWidth(td, width);
        fillCell(td, cell, docId);
        if (editingAt(this.editing, r, c)) putCellField(view, td);
        if (r === 0) {
          td.appendChild(button('addColumn', c, 'Insert column', 'col-before'));
          if (c === columns - 1) td.appendChild(button('addColumn', columns, 'Insert column', 'col-after'));
          if (columns > 1) td.appendChild(button('removeColumn', c, 'Remove column', 'col-remove'));
          td.appendChild(button('sort', c, 'Sort by column', 'col-sort'));
          td.appendChild(grip());
          td.appendChild(resizeHandle(view, c));
        }
        if (c === 0) {
          if (r > 0) td.appendChild(button('addRow', r, 'Insert row', 'row-before'));
          if (r === rows - 1) td.appendChild(button('addRow', rows, 'Insert row', 'row-after'));
        }
        if (c === columns - 1 && r > 0) td.appendChild(button('removeRow', r, 'Remove row', 'row-remove'));
        tr.appendChild(td);
      });
    });
    wrap.appendChild(table);
    wrap.appendChild(button('source', 0, 'Edit source', 'top-right'));
    return wrap;
  }
  /*
   * Same shape (rows, columns, alignments): the cells whose source changed get their new content,
   * the positions are updated and the cell editor moves to the edited cell. The field value is read
   * again only when a change that did not come from the field changed its range.
   */
  override updateDOM(dom: HTMLElement, view: EditorView, from: TableWidget): boolean {
    const { model } = this;
    const old = from.model;
    if (from.html !== this.html || old.rows.length !== model.rows.length || old.columns !== model.columns || old.aligns.join() !== model.aligns.join()) return false;
    const table = dom.querySelector('table');
    if (!table) return false;
    dom.dataset['length'] = String(this.source.length);
    for (let r = 0; r < model.rows.length; r++) {
      const cells = (model.rows[r] as RowModel).cells;
      const oldCells = (old.rows[r] as RowModel).cells;
      const tr = table.rows[r];
      if (!tr) return false;
      for (let c = 0; c < cells.length; c++) {
        const td = tr.cells[c];
        if (!td) return false;
        this.updateCell(view, td, r, c, cells[c] as CellModel, from, oldCells[c] as CellModel);
      }
    }
    if (from.widths !== this.widths) this.updateWidths(table, from);
    return true;
  }
  /** The columns whose width changed get their new width. */
  private updateWidths(table: HTMLTableElement, from: TableWidget): void {
    for (let c = 0; c < this.model.columns; c++) {
      const width = this.widths?.[c] ?? null;
      if (width !== (from.widths?.[c] ?? null)) applyColumnWidth(table, c, width);
    }
  }
  /** One cell in `updateDOM`: its position, then the cell editor, or the rendered text when its source changed. */
  private updateCell(view: EditorView, td: HTMLElement, row: number, column: number, cell: CellModel, from: TableWidget, oldCell: CellModel): void {
    if (cell.pos !== oldCell.pos) td.dataset['pos'] = String(cell.pos);
    const editing = editingAt(this.editing, row, column);
    const wasEditing = editingAt(from.editing, row, column);
    if (editing && !wasEditing) {
      putCellField(view, td);
    } else if (editing) {
      if (this.editing?.version !== from.editing?.version) resetCellField(view, td);
    } else if (wasEditing || this.source.slice(cell.pos, cell.end) !== from.source.slice(oldCell.pos, oldCell.end)) {
      clearCell(td);
      fillCell(td, cell, view.state.facet(docIdFacet));
    }
  }
  /*
   * Waiting for a double-click: the editor leaves a left click in the table to the browser, so the
   * cell text can be selected and copied and the table stays rendered. The "+"/"×" buttons still get it.
   */
  override ignoreEvent(event: Event): boolean {
    // The cell editor's field handles its own events.
    if (event.target instanceof Element && event.target.closest(`.${CELL_EDITOR}`)) return true;
    // A resize handle handles its own pointer events.
    if (event.target instanceof Element && event.target.closest(`.${RESIZE_HANDLE}`)) return true;
    // A selection in the rendered table: the browser copies what the user sees (HTML and tab-separated text).
    if (event.type === 'copy') return hasTableSelection();
    if (event.type !== 'mousedown' || (event as MouseEvent).button !== 0 || !(event.target instanceof HTMLElement)) return false;
    if (event.target.closest(`.${TABLE_BUTTON}`)) return false;
    // Ctrl/Cmd-click on a file path or a commit opens it (main.ts).
    if ((event as MouseEvent).ctrlKey || (event as MouseEvent).metaKey) {
      if (event.target.closest('.md-path, .md-commit')) return false;
    }
    const view = EditorView.findFromDOM(event.target.closest<HTMLElement>('.cm-editor') ?? event.target);
    return view?.state.facet(awaitingDoubleClick) ?? false;
  }
}

/* ---------- Math and Mermaid widgets (lazy chunks src/heavy/math.ts, src/heavy/mermaid.ts) ---------- */

type MathModule = typeof import('./heavy/math');
let mathModule: MathModule | null = null;
// A failed chunk load is retried by the next widget drawn (lazy()).
const mathLoad = lazy(() =>
  import('./heavy/math').then((m) => {
    heavyStats.chunks.push('math');
    return (mathModule = m);
  }),
);
const mermaidLoad = lazy(() =>
  import('./heavy/mermaid').then((m) => {
    heavyStats.chunks.push('mermaid');
    return m;
  }),
);

/** Measured widget heights by source key (`estimatedHeight` of the next widget for the same source). */
const heights = new Lru<number>(2000, 2000);

const warnLoad = (e: unknown): void => console.warn('markdone: lazy chunk not loaded', e);

/** Measures the widget after its content arrived (its height changes). */
function measured(view: EditorView, el: HTMLElement, key: string): void {
  view.requestMeasure({ read: () => el.offsetHeight, write: (h) => h > 0 && heights.set(key, h) });
}

class MathWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly display: boolean,
  ) {
    super();
  }
  override eq(other: MathWidget): boolean {
    return other.src === this.src && other.display === this.display;
  }
  override get estimatedHeight(): number {
    return this.display ? (heights.get(`M${keyOf(this.src)}`) ?? 48) : -1;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'md-math md-math-block' : 'md-math';
    if (mathModule) {
      mathModule.renderMath(el, this.src, this.display);
      return el;
    }
    // First formula of the session: the source until KaTeX is loaded.
    el.textContent = this.src;
    // A widget built before math was turned off (a refresh replaces it): no chunk load.
    if (!features.math) return el;
    el.classList.add('md-math-pending');
    void mathLoad().then((m) => {
      if (!el.isConnected) return;
      el.textContent = '';
      el.classList.remove('md-math-pending');
      m.renderMath(el, this.src, this.display);
      if (this.display) measured(view, el, `M${keyOf(this.src)}`);
      else view.requestMeasure();
    }, warnLoad);
    return el;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class MermaidWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly dark: boolean,
  ) {
    super();
  }
  override eq(other: MermaidWidget): boolean {
    return other.src === this.src && other.dark === this.dark;
  }
  override get estimatedHeight(): number {
    return heights.get(`G${keyOf(this.src)}`) ?? 240;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    // A widget built before Mermaid was turned off (a refresh replaces it): the source, no chunk load.
    if (!features.mermaid) {
      el.className = 'md-mermaid';
      el.textContent = this.src;
      return el;
    }
    el.className = 'md-mermaid md-mermaid-pending';
    el.style.minHeight = `${this.estimatedHeight}px`;
    void mermaidLoad().then((m) => {
      if (!el.isConnected) return;
      const done = () => {
        el.style.minHeight = '';
        measured(view, el, `G${keyOf(this.src)}`);
      };
      m.fillMermaid(el, this.src, this.dark, done);
      // Cache hit: filled at once.
      if (!el.classList.contains('md-mermaid-pending')) done();
    }, warnLoad);
    return el;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/* ---------- HTML blocks (lazy chunk src/heavy/html.ts) ---------- */

type HtmlModule = typeof import('./heavy/html');
let htmlModule: HtmlModule | null = null;
const htmlLoad = lazy(() =>
  import('./heavy/html').then((m) => {
    heavyStats.chunks.push('html');
    return (htmlModule = m);
  }),
);

class HtmlWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly docId: string,
    readonly remoteImages: boolean,
  ) {
    super();
  }
  override eq(other: HtmlWidget): boolean {
    return other.src === this.src && other.docId === this.docId && other.remoteImages === this.remoteImages;
  }
  override get estimatedHeight(): number {
    return heights.get(`H${keyOf(this.src)}`) ?? -1;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'md-html';
    // As the table widget: a click focuses the block, so the editor leaves the selection inside it alone.
    el.tabIndex = -1;
    if (htmlModule) {
      this.fill(view, el, htmlModule);
      return el;
    }
    // First HTML block of the session: the source until the sanitizer is loaded.
    el.classList.add('md-html-source');
    el.textContent = this.src;
    void htmlLoad().then((m) => {
      if (el.isConnected) this.fill(view, el, m);
    }, warnLoad);
    return el;
  }
  /** The sanitized block in `el`; the source (`md-html-source`) when the sanitizer refuses it. */
  private fill(view: EditorView, el: HTMLElement, m: HtmlModule): void {
    const frag = m.sanitizeHtml(this.src, this.docId, this.remoteImages);
    heavyStats.htmlBuilds++;
    if (!frag) {
      el.classList.add('md-html-source');
      el.textContent = this.src;
      return;
    }
    // Both set: CSS keeps the aspect (`height: auto`).
    for (const img of frag.querySelectorAll('img[width][height]')) img.removeAttribute('height');
    el.classList.remove('md-html-source');
    el.textContent = '';
    el.append(frag);
    // `load`, `error` and `toggle` do not bubble: listen in the capture phase.
    const key = `H${keyOf(this.src)}`;
    for (const type of ['load', 'error', 'toggle']) el.addEventListener(type, () => measured(view, el, key), true);
    measured(view, el, key);
  }
  /*
   * As the table widget: while the page waits for a double-click, a click does not move the caret
   * into the block (text can be selected). A click on a `summary` always goes to the browser (it
   * toggles its `details`); Ctrl/Cmd-clicks go to the page handler (links).
   */
  override ignoreEvent(event: Event): boolean {
    if (event.type !== 'mousedown' || (event as MouseEvent).button !== 0 || !(event.target instanceof HTMLElement)) return false;
    if ((event as MouseEvent).ctrlKey || (event as MouseEvent).metaKey) return false;
    if (event.target.closest('summary')) return true;
    const view = EditorView.findFromDOM(event.target.closest<HTMLElement>('.cm-editor') ?? event.target);
    return view?.state.facet(awaitingDoubleClick) ?? false;
  }
}

type DrawioModule = typeof import('./heavy/drawio');
let drawioModule: DrawioModule | null = null;
const drawioLoad = lazy(() =>
  import('./heavy/drawio').then((m) => {
    heavyStats.chunks.push('drawio');
    return (drawioModule = m);
  }),
);

/** Height of a draw.io widget before its frame reports one. */
const DRAWIO_HEIGHT = 200;

class DrawioWidget extends WidgetType {
  constructor(
    readonly docId: string,
    readonly ref: DrawioRef,
    readonly dark: boolean,
    readonly version: number,
  ) {
    super();
  }
  private get heightKey(): string {
    return `D${drawioKey(this.docId, this.ref.path)}\n${this.ref.page ?? ''}`;
  }
  override eq(other: DrawioWidget): boolean {
    return other.docId === this.docId && other.ref.path === this.ref.path && other.ref.page === this.ref.page && other.dark === this.dark && other.version === this.version;
  }
  override get estimatedHeight(): number {
    return heights.get(this.heightKey) ?? DRAWIO_HEIGHT;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'md-drawio';
    const header = document.createElement('div');
    header.className = 'md-drawio-header';
    header.textContent = this.ref.page === null ? this.ref.path : `${this.ref.path} \u00b7 ${this.ref.page}`;
    const body = document.createElement('div');
    body.className = 'md-drawio-body';
    body.style.minHeight = `${this.estimatedHeight}px`;
    el.append(header, body);
    void drawioLoad().then((m) => {
      if (!el.isConnected) return;
      const spec = { docId: this.docId, path: this.ref.path, page: this.ref.page, dark: this.dark, version: this.version };
      m.mountDrawio(body, spec, () => measured(view, el, this.heightKey));
    }, warnLoad);
    return el;
  }
  override destroy(dom: HTMLElement): void {
    const body = dom.querySelector<HTMLElement>('.md-drawio-body');
    if (body) drawioModule?.releaseDrawio(body);
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** Mermaid theme: follows `theme.dark` (setDarkTheme). */
let darkTheme = false;

/**
 * Content ranges, one per line, of [from, to) inside `node` without its container markers: on each
 * line after the node's first line, the blockquote `>` markers (the node's QuoteMark children, each
 * with one space) and up to the list indentation of the node's first line are left out. Null when
 * the node has no such markers ([from, to) is the content as is).
 */
function blockLines(state: EditorState, node: SyntaxNode, from: number, to: number): LineRange[] | null {
  const { doc } = state;
  const first = doc.lineAt(node.from);
  const indent = doc.sliceString(first.from, node.from).replace(/^(?:[ \t]*>[ ]?)*/, '').length;
  const quotes = node.getChildren('QuoteMark');
  if (quotes.length === 0 && indent === 0) return null;
  const out: LineRange[] = [];
  let q = 0;
  for (let pos = from; ; ) {
    const line = doc.lineAt(pos);
    const end = Math.min(line.to, to);
    if (pos === line.from && line.number > first.number) {
      while (q < quotes.length && (quotes[q] as SyntaxNode).from < line.from) q++;
      for (let m = quotes[q]; m && m.to <= line.to; m = quotes[++q]) pos = doc.sliceString(m.to, m.to + 1) === ' ' ? m.to + 1 : m.to;
      for (let n = 0; n < indent && pos < end && doc.sliceString(pos, pos + 1) === ' '; n++) pos++;
    }
    out.push({ from: Math.min(pos, end), to: end });
    if (line.to >= to) break;
    pos = line.to + 1;
  }
  return out;
}

/** Text of [from, to) inside `node` without its container markers (`blockLines`). */
function blockText(state: EditorState, node: SyntaxNode, from: number, to: number): string {
  const ranges = blockLines(state, node, from, to);
  return ranges ? ranges.map((r) => state.doc.sliceString(r.from, r.to)).join('\n') : state.doc.sliceString(from, to);
}

/** Text between the `MathMark`s of an InlineMath/BlockMath node (to the node end when unclosed). */
function mathSource(state: EditorState, node: SyntaxNode): string {
  const m = node.getChildren('MathMark');
  const open = m[0];
  const close = m.length > 1 ? m[m.length - 1] : undefined;
  return blockText(state, node, open ? open.to : node.from, close ? close.from : node.to).trim();
}

/** Language word of a fenced code block's info string ('' when none). */
function fenceInfo(state: EditorState, node: SyntaxNode): string {
  const info = node.getChild('CodeInfo');
  return info ? (state.doc.sliceString(info.from, info.to).trim().split(/\s/)[0] ?? '') : '';
}

/** Body of a fenced code block: from the line after the opening fence to the end of the line before the closing fence. */
function fenceBody(state: EditorState, node: SyntaxNode): { from: number; to: number } {
  const from = Math.min(node.to, state.doc.lineAt(node.from).to + 1);
  const marks = node.getChildren('CodeMark');
  const close = marks.length > 1 ? marks[marks.length - 1] : undefined;
  const to = close ? Math.max(from, state.doc.lineAt(close.from).from - 1) : node.to;
  return { from, to };
}

/**
 * The project file path written as inline code (`src/Foo.kt`), or `null`. Relative only: no scheme,
 * no leading `/` or `~`, no spaces. It needs a `/` or a file extension (`README.md`).
 */
export function codePath(text: string): string | null {
  const t = text.trim();
  if (!/^[\w.@+-]+(\/[\w.@+-]+)*$/.test(t) || !/\/|\.[A-Za-z0-9]{1,8}$/.test(t)) return null;
  return t;
}

/** The text inside an `InlineCode` node, without its backticks. */
export function inlineCodeText(state: EditorState, node: SyntaxNode): string {
  const marks = node.getChildren('CodeMark');
  const from = marks[0]?.to ?? node.from;
  const to = marks.length > 1 ? (marks[marks.length - 1]?.from ?? node.to) : node.to;
  return state.doc.sliceString(from, to);
}

/** The commit hash written as inline code (`9d0bd5c`, 7 to 40 hex digits, any case), or `null`. */
export function codeCommit(text: string): string | null {
  // Shorter than a hash: no trim and no regex for most inline code.
  if (text.length < 7) return null;
  const t = text.trim();
  if (t.length < 7 || t.length > 40 || !/^[0-9a-f]+$/i.test(t)) return null;
  return t;
}

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const hr = Decoration.replace({ widget: new HrWidget() });
const htmlBr = Decoration.replace({ widget: new HtmlBrWidget() });
const htmlAnchor = Decoration.replace({ widget: new HtmlAnchorWidget() });
const mark = (cls: string) => Decoration.mark({ class: cls });
const marks = {
  Emphasis: mark('md-em'),
  StrongEmphasis: mark('md-strong'),
  Strikethrough: mark('md-strike'),
  InlineCode: mark('md-code'),
  link: mark('md-link'),
  marker: mark('md-marker'),
  html: mark('md-html-source'),
  footnote: mark('md-footnote'),
  number: mark('md-list-number'),
};
const lineDeco = (cls: string) => Decoration.line({ class: cls });
const lines = {
  quote: lineDeco('md-quote'),
  frontmatter: lineDeco('md-frontmatter'),
  tableSrc: lineDeco('md-table-src'),
  heading: [1, 2, 3, 4, 5, 6].map((n) => lineDeco(`md-h md-h${n}`)),
};
/** Mark decorations by class (code highlighting). */
const markCache = new Map<string, Decoration>();
function markOf(cls: string): Decoration {
  let deco = markCache.get(cls);
  if (!deco) markCache.set(cls, (deco = Decoration.mark({ class: cls })));
  return deco;
}
const codeLines = new Map<string, Decoration>();
function codeLine(lang: string): Decoration {
  let deco = codeLines.get(lang);
  if (!deco) {
    deco = Decoration.line({ class: 'md-codeblock', attributes: { 'data-lang': lang } });
    codeLines.set(lang, deco);
  }
  return deco;
}

/** Inline marker nodes whose parent decides that they are hidden on inactive lines. */
const INLINE_MARKS: Record<string, string[]> = {
  EmphasisMark: ['Emphasis', 'StrongEmphasis'],
  StrikethroughMark: ['Strikethrough'],
  CodeMark: ['InlineCode'],
  FootnoteMark: ['FootnoteReference'],
};

/*
 * CodeMirror estimates the lines out of view from one line height, measured on the first short visible
 * line that holds plain text only. When that height changes, it drops every measured height and the
 * scroll position jumps. This mark keeps the lines of another font size out of that measure.
 */
const notMeasured = Decoration.mark({});

/**
 * Adds a line decoration to every line of [from, to] that is inside [vFrom, vTo]. `sized`: the
 * decoration changes the line height, the line text also gets `notMeasured`.
 */
function eachLine(state: EditorState, from: number, to: number, vFrom: number, vTo: number, deco: Decoration, out: Range<Decoration>[], sized = false): void {
  let pos = Math.max(from, vFrom);
  const end = Math.min(to, vTo);
  while (pos <= end) {
    const line = state.doc.lineAt(pos);
    out.push(deco.range(line.from));
    if (sized && line.to > line.from) out.push(notMeasured.range(line.from, line.to));
    pos = line.to + 1;
  }
}

function headingLevel(name: string): number {
  if (name.startsWith('ATXHeading')) return Number(name.slice(10));
  if (name === 'SetextHeading1') return 1;
  if (name === 'SetextHeading2') return 2;
  return 0;
}

/**
 * Marker [from, to): `md-marker` on an active line, else hidden. A plugin cannot replace a line
 * break, so a marker that spans lines is never hidden.
 */
function marker(reveal: Reveal, from: number, to: number, out: Range<Decoration>[]): void {
  if (to <= from) return;
  const hidden = !reveal.at(from) && reveal.state.doc.lineAt(from).to >= to;
  out.push((hidden ? hide : marks.marker).range(from, to));
}

/** Nodes that can hold a block widget, so that several visible ranges can share them. */
const SPLIT_CONTAINERS = new Set(['Document', 'BulletList', 'OrderedList', 'ListItem', 'Blockquote']);

/**
 * `docChanged`: this update changes the document (typing), so code blocks are never sliced,
 * hashed or highlighted in it (heavy/highlight.ts).
 */
function buildInline(view: EditorView, code: CodeHighlighter, docChanged: boolean): DecorationSet {
  const { state } = view;
  code.begin();
  const reveal = new Reveal(state);
  const out: Range<Decoration>[] = [];
  const seen = new Set<number>();
  let nodes = 0;
  const tree = syntaxTree(state);
  // Inline HTML by parent block start, then by tag start: paired once per block per build.
  const htmlBlocks = new Map<number, Map<number, InlineHtml>>();
  // Pairs (by open tag start) whose content mark is added.
  const htmlMarked = new Set<number>();
  const inlineHtml = (tag: SyntaxNode): InlineHtml | undefined => {
    let block = tag.parent;
    while (block && block.name !== 'Paragraph' && headingLevel(block.name) === 0) block = block.parent;
    if (!block) return undefined;
    let tags = htmlBlocks.get(block.from);
    if (!tags) {
      tags = new Map();
      for (const h of inlineHtmlOf(block, (a, b) => state.doc.sliceString(a, b))) {
        tags.set(h.open.from, h);
        if ('close' in h) tags.set(h.close.from, h);
      }
      htmlBlocks.set(block.from, tags);
    }
    return tags.get(tag.from);
  };
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    tree.iterate({
      from: vFrom,
      to: vTo,
      enter: (ref: SyntaxNodeRef): boolean | undefined => {
        nodes++;
        const { name, from, to } = ref;
        /*
         * Several visible ranges can share a node; decorate each node once. A container is entered
         * again: a block widget (a table in a list item) splits it into several ranges, and its
         * children in the next range need their decorations (its own line decorations are clipped to the range).
         */
        const key = from * 64 + (ref.type.id % 64);
        if (!SPLIT_CONTAINERS.has(name) && seen.has(key)) return false;
        seen.add(key);
        const level = headingLevel(name);
        if (level > 0) {
          const deco = lines.heading[level - 1];
          if (deco) eachLine(state, from, to, vFrom, vTo, deco, out, true);
          return;
        }
        switch (name) {
          case 'Table':
            // Rendered by the table field; when the caret is inside, the source is shown.
            eachLine(state, from, to, vFrom, vTo, lines.tableSrc, out, true);
            return false;
          case 'HeaderMark': {
            const heading = ref.node.parent;
            if (!heading) return;
            const line = state.doc.lineAt(from);
            if (heading.name.startsWith('Setext') || reveal.at(from)) {
              marker(reveal, from, to, out);
              return;
            }
            // ATX: hide the marks and the space between them and the text.
            if (from === heading.from) {
              let end = to;
              while (end < line.to && state.doc.sliceString(end, end + 1) === ' ') end++;
              out.push(hide.range(from, end));
            } else {
              let start = from;
              while (start > line.from && state.doc.sliceString(start - 1, start) === ' ') start--;
              out.push(hide.range(start, to));
            }
            return;
          }
          case 'Emphasis':
          case 'StrongEmphasis':
          case 'Strikethrough':
            out.push(marks[name].range(from, to));
            return;
          case 'InlineCode': {
            // A file path or a commit is marked only when the IDE said it exists (async, `paths`, `commits`).
            const docId = state.facet(docIdFacet);
            const text = inlineCodeText(state, ref.node);
            const path = codePath(text);
            const hash = path ? null : codeCommit(text);
            if (path && pathExists(docId, path)) {
              out.push(Decoration.mark({ class: 'md-code md-path', attributes: { 'data-path': path } }).range(from, to));
            } else if (hash && commitExists(docId, hash)) {
              out.push(Decoration.mark({ class: 'md-code md-commit', attributes: { 'data-commit': hash } }).range(from, to));
            } else {
              out.push(marks.InlineCode.range(from, to));
            }
            return;
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
          case 'CodeMark':
          case 'FootnoteMark': {
            const parent = ref.node.parent;
            if (!parent) return;
            if (INLINE_MARKS[name]?.includes(parent.name) || parent.name === 'FencedCode') marker(reveal, from, to, out);
            return;
          }
          case 'FootnoteReference':
            out.push(marks.footnote.range(from, to));
            return;
          case 'FootnoteLabel':
            out.push(marks.footnote.range(from, to));
            return false;
          case 'Link':
            linkDecorations(reveal, ref.node, out);
            return;
          case 'Image':
            return imageDecorations(state, reveal, ref.node, out);
          case 'Autolink':
            // `<url>`: the angle brackets are markers.
            for (const m of ref.node.getChildren('LinkMark')) marker(reveal, m.from, m.to, out);
            return;
          case 'URL': {
            const parent = ref.node.parent?.name;
            if (parent !== 'Link' && parent !== 'Image' && parent !== 'LinkReference') out.push(marks.link.range(from, to));
            return;
          }
          case 'ListMark': {
            const item = ref.node.parent;
            if (reveal.at(from)) {
              out.push(marks.marker.range(from, to));
              return;
            }
            if (item?.parent?.name === 'OrderedList') {
              out.push(marks.number.range(from, to));
              return;
            }
            if (item?.parent?.name !== 'BulletList') return;
            const next = ref.node.nextSibling;
            if (next?.name === 'Task') {
              // A task item shows only its check box.
              const end = Math.min(next.from, state.doc.lineAt(from).to);
              out.push(hide.range(from, end));
            } else {
              out.push(bullet.range(from, to));
            }
            return;
          }
          case 'TaskMarker':
            if (reveal.at(from)) {
              out.push(marks.marker.range(from, to));
            } else {
              const checked = /x/i.test(state.doc.sliceString(from + 1, from + 2));
              out.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(from, to));
            }
            return;
          case 'Blockquote':
            eachLine(state, from, to, vFrom, vTo, lines.quote, out);
            return;
          case 'QuoteMark': {
            if (reveal.at(from)) {
              out.push(marks.marker.range(from, to));
            } else {
              out.push(hide.range(from, quoteMarkEnd(state, from, to)));
            }
            return;
          }
          case 'FencedCode':
          case 'CodeBlock': {
            const lang = name === 'FencedCode' ? fenceInfo(state, ref.node) : '';
            eachLine(state, from, to, vFrom, vTo, codeLine(lang), out, true);
            const hl = lang && features.highlight ? hljsName(lang) : null;
            if (hl) {
              // Highlight marks for the visible part of the block; in a quote or a list item, of the text without the markers.
              const body = fenceBody(state, ref.node);
              const node = ref.node;
              const tokens = body.to > body.from ? code.tokens(body.from, body.to, hl, !docChanged, () => blockLines(state, node, body.from, body.to)) : null;
              if (tokens) {
                for (const [a, z, cls] of tokens) {
                  const s = body.from + a;
                  const e = Math.min(body.from + z, body.to);
                  if (e > vFrom && s < vTo && e > s) out.push(markOf(cls).range(s, e));
                }
              }
            }
            return;
          }
          case 'InlineMath': {
            // One-line formula on an inactive line: rendered; else the source with `$` markers.
            if (features.math && !reveal.at(from) && state.doc.lineAt(from).to >= to) {
              const src = mathSource(state, ref.node);
              const display = state.doc.sliceString(from, from + 2) === '$$';
              if (src) {
                out.push(Decoration.replace({ widget: new MathWidget(src, display) }).range(from, to));
                return false;
              }
            }
            for (const m of ref.node.getChildren('MathMark')) out.push(marks.marker.range(m.from, m.to));
            return false;
          }
          case 'BlockMath':
            // Rendered by the block field; when the caret is inside, the source with `$$` markers.
            for (const m of ref.node.getChildren('MathMark')) out.push(marks.marker.range(m.from, m.to));
            return false;
          case 'CodeInfo':
            marker(reveal, from, to, out);
            return;
          case 'HorizontalRule':
            if (reveal.at(from)) out.push(marks.marker.range(from, to));
            else out.push(hr.range(from, to));
            return false;
          case 'FrontMatter':
            eachLine(state, from, to, vFrom, vTo, lines.frontmatter, out, true);
            return;
          case 'FrontMatterMark':
            out.push(marks.marker.range(from, to));
            return;
          case 'HTMLTag': {
            const h = features.html ? inlineHtml(ref.node) : undefined;
            if (h) {
              inlineHtmlDecorations(state, reveal, h, from, htmlMarked, out);
              return false;
            }
            if (to > from) out.push(marks.html.range(from, to));
            return false;
          }
          case 'HTMLBlock':
          case 'Comment':
          case 'CommentBlock':
          case 'ProcessingInstructionBlock':
            // Raw HTML shown as source text (an HTML block is rendered by the block field).
            if (to > from) out.push(marks.html.range(from, to));
            return false;
        }
      },
    });
  }
  code.end();
  stats.builds++;
  stats.lastBuildNodes = nodes;
  stats.maxBuildNodes = Math.max(stats.maxBuildNodes, nodes);
  return Decoration.set(out, true);
}

/** End of the hidden `>`: after its space, and after the range prefix on the first line of a note. */
function quoteMarkEnd(state: EditorState, from: number, to: number): number {
  const end = state.doc.sliceString(to, to + 1) === ' ' ? to + 1 : to;
  if (!notesListEnabled() && !noteRangesEnabled()) return end;
  const line = state.doc.lineAt(from);
  if (line.from !== from || noteStartingAt(state.field(notesField), from) < 0) return end;
  const textStart = notePrefixEnd(line.text);
  return textStart > 0 ? from + textStart : end;
}

/**
 * Decorations of the inline HTML construct `h` for its tag at `from`. Tags follow the reveal rule of
 * their own line, as markers; the content mark of a pair stays (added once, `marked`). A widget
 * never replaces a line break.
 */
function inlineHtmlDecorations(state: EditorState, reveal: Reveal, h: InlineHtml, from: number, marked: Set<number>, out: Range<Decoration>[]): void {
  const oneLine = (a: number, b: number) => state.doc.lineAt(a).to >= b;
  switch (h.kind) {
    case 'br':
    case 'img': {
      const { from: a, to: b } = h.open;
      if (reveal.at(a) || !oneLine(a, b)) marker(reveal, a, b, out);
      else if (h.kind === 'br') out.push(htmlBr.range(a, b));
      else out.push(Decoration.replace({ widget: new ImageWidget(imageSource(state.facet(docIdFacet), h.src), h.alt) }).range(a, b));
      return;
    }
    case 'anchor': {
      // Both tags with the open tag.
      if (from !== h.open.from) return;
      if (reveal.at(from) || !oneLine(from, h.close.to)) {
        marker(reveal, h.open.from, h.open.to, out);
        marker(reveal, h.close.from, h.close.to, out);
      } else {
        out.push(htmlAnchor.range(from, h.close.to));
      }
      return;
    }
    case 'mark':
    case 'link': {
      const tag = from === h.open.from ? h.open : h.close;
      marker(reveal, tag.from, tag.to, out);
      if (marked.has(h.open.from) || h.open.to >= h.close.from) return;
      marked.add(h.open.from);
      out.push(inlineHtmlMark(h).range(h.open.to, h.close.from));
      return;
    }
  }
}

/** The content mark of a pair: format class, checked color style, or link. */
function inlineHtmlMark(h: InlineHtml & { kind: 'mark' | 'link' }): Decoration {
  if (h.kind === 'link') return Decoration.mark({ class: 'md-link', attributes: { 'data-href': h.href } });
  if (h.style === undefined) return markOf(h.cls);
  return Decoration.mark({ class: h.cls, attributes: { style: h.style } });
}

function linkDecorations(reveal: Reveal, link: SyntaxNode, out: Range<Decoration>[]): void {
  const linkMarks: SyntaxNode[] = [];
  for (let c = link.firstChild; c; c = c.nextSibling) if (c.name === 'LinkMark') linkMarks.push(c);
  const open = linkMarks[0];
  const close = linkMarks[1];
  if (!open || !close || open.to >= close.from) return;
  out.push(marks.link.range(open.to, close.from));
  marker(reveal, open.from, open.to, out);
  // `](url "title")` (or `]` alone): hidden as one piece when its start line is inactive.
  marker(reveal, close.from, link.to, out);
}

function imageDecorations(state: EditorState, reveal: Reveal, image: SyntaxNode, out: Range<Decoration>[]): boolean {
  const linkMarks = image.getChildren('LinkMark');
  const open = linkMarks[0];
  const close = linkMarks[1];
  const oneLine = state.doc.lineAt(image.from).number === state.doc.lineAt(image.to).number;
  if (reveal.at(image.from) || reveal.at(image.to) || !oneLine || !open || !close) {
    // Source: `![` and `](src)` as markers, the alt text as text.
    if (open && close && open.to <= close.from) {
      out.push(marks.marker.range(open.from, open.to));
      out.push(marks.marker.range(close.from, image.to));
    } else {
      out.push(marks.marker.range(image.from, image.to));
    }
    return false;
  }
  const url = image.getChild('URL');
  // Reference images (`![a][ref]`) have no URL here: left as text.
  if (!url) return false;
  const source = imageSource(state.facet(docIdFacet), state.doc.sliceString(url.from, url.to));
  const alt = state.doc.sliceString(open.to, close.from);
  out.push(Decoration.replace({ widget: new ImageWidget(source, alt) }).range(image.from, image.to));
  return false;
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    readonly code: CodeHighlighter;
    constructor(view: EditorView) {
      this.code = new CodeHighlighter(
        () => view.state.doc,
        () => view.dispatch({ effects: refresh.of(null) }),
      );
      this.decorations = buildInline(view, this.code, false);
    }
    update(u: ViewUpdate): void {
      if (u.docChanged) this.code.map(u.changes);
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.startState.field(notesField) !== u.state.field(notesField) ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(refresh) || e.is(pathsChanged) || e.is(commitsChanged)))
      ) {
        this.decorations = buildInline(u.view, this.code, u.docChanged);
      }
    }
    destroy(): void {
      this.code.destroy();
    }
  },
  { decorations: (v) => v.decorations },
);

/* ---------- Block widgets (tables, math, Mermaid): StateField limited to a window ---------- */

interface Win {
  from: number;
  to: number;
}

const setWindow = StateEffect.define<Win>();
/** Margin around the viewport and the selection head, in lines. */
const MARGIN_LINES = 200;

interface TableState {
  win: Win;
  decos: DecorationSet;
  /** `generation` the widgets were built with. */
  gen: number;
}

function around(state: EditorState, from: number, to: number): Win {
  const { doc } = state;
  const a = doc.lineAt(from).number;
  const b = doc.lineAt(to).number;
  return { from: doc.line(Math.max(1, a - MARGIN_LINES)).from, to: doc.line(Math.min(doc.lines, b + MARGIN_LINES)).to };
}

/*
 * Table models, LRU keyed by the `html` setting and `<length>:<53-bit hash>` of the table source
 * (the model is relative to the table start, so it does not depend on the position). No source
 * strings are kept as keys.
 * Bound: at most TABLE_CACHE_ENTRIES models and TABLE_CACHE_CHARS source characters in total (a
 * model is about the size of its source); a table larger than the char bound is not cached.
 */
const TABLE_CACHE_ENTRIES = 256;
const TABLE_CACHE_CHARS = 1 << 20;
const tableCache = new Map<string, { model: TableModel; chars: number }>();
let tableCacheChars = 0;

function modelOf(state: EditorState, table: SyntaxNode, source: string): TableModel {
  const key = `${features.html ? 'h' : 's'}${source.length}:${hash53(source)}`;
  const hit = tableCache.get(key);
  if (hit) {
    // Most recently used last.
    tableCache.delete(key);
    tableCache.set(key, hit);
    return hit.model;
  }
  const model = tableModel(table, (a, b) => state.doc.sliceString(a, b), features.html);
  const chars = source.length;
  if (chars > TABLE_CACHE_CHARS) return model;
  while (tableCache.size >= TABLE_CACHE_ENTRIES || tableCacheChars + chars > TABLE_CACHE_CHARS) {
    const [oldKey, old] = tableCache.entries().next().value as [string, { chars: number }];
    tableCache.delete(oldKey);
    tableCacheChars -= old.chars;
  }
  tableCache.set(key, { model, chars });
  tableCacheChars += chars;
  return model;
}

function tableWidget(state: EditorState, table: SyntaxNode): Decoration {
  const source = state.doc.sliceString(table.from, table.to);
  const edit = state.field(cellEdit, false);
  const editing = edit && !edit.popup && edit.table === table.from ? { row: edit.row, column: edit.column, version: edit.version } : null;
  const model = modelOf(state, table, source);
  return Decoration.replace({ widget: new TableWidget(source, model, features.html, editing, widthsOf(state, table.from, model.columns)), block: true });
}

/** Longest paragraph that can be a draw.io reference. */
const MAX_DRAWIO_REF = 1000;

/** Block widget of a top-level paragraph that is a draw.io reference (image or link alone, or a `drawio:` line); null otherwise. */
function drawioWidget(state: EditorState, para: SyntaxNode): Decoration | null {
  if (para.parent?.name !== 'Document' || para.to - para.from > MAX_DRAWIO_REF) return null;
  const text = state.doc.sliceString(para.from, para.to);
  if (!/\.drawio/i.test(text)) return null;
  const ref = parseDrawioRef(text, drawioPattern);
  if (!ref) return null;
  const docId = state.facet(docIdFacet);
  const version = drawioVersions.get(drawioKey(docId, ref.path)) ?? 0;
  return Decoration.replace({ widget: new DrawioWidget(docId, ref, darkTheme, version), block: true });
}

/** Block widget of a table, a `$$` block, a Mermaid fence or an HTML block; null for other nodes. */
function blockWidget(state: EditorState, node: SyntaxNode): Decoration | null {
  if (node.name === 'Table') return tableWidget(state, node);
  if (node.name === 'HTMLBlock') {
    if (!features.html) return null;
    const src = blockText(state, node, node.from, node.to);
    const docId = state.facet(docIdFacet);
    // Sanitizer loaded and the block refused: the source, as other raw HTML.
    if (htmlModule && !htmlModule.rendersHtml(src, docId, remoteImages)) return null;
    return Decoration.replace({ widget: new HtmlWidget(src, docId, remoteImages), block: true });
  }
  if (node.name === 'BlockMath') {
    if (!features.math) return null;
    const src = mathSource(state, node);
    return src ? Decoration.replace({ widget: new MathWidget(src, true), block: true }) : null;
  }
  if (!features.mermaid || fenceInfo(state, node) !== 'mermaid') return null;
  const body = fenceBody(state, node);
  return Decoration.replace({ widget: new MermaidWidget(blockText(state, node, body.from, body.to), darkTheme), block: true });
}

class SoftBreakWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }
  override toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.textContent = ' ';
    return el;
  }
}

const softBreak = Decoration.replace({ widget: new SoftBreakWidget() });

/**
 * Replaces each single line feed of `para` (and the quote marks and indentation of the next line)
 * with a space. A hard break (`HardBreak` ends after its line feed) stays. A paragraph that the
 * caret or the selection touches shows its source.
 */
function softBreakDecorations(state: EditorState, para: SyntaxNode, out: Range<Decoration>[]): void {
  if (touches(state, para.from, para.to)) return;
  const hardEnds = new Set<number>();
  for (let c = para.firstChild; c; c = c.nextSibling) if (c.name === 'HardBreak') hardEnds.add(c.to);
  const { doc } = state;
  const last = doc.lineAt(para.to).number;
  for (let n = doc.lineAt(para.from).number; n < last; n++) {
    const line = doc.line(n);
    if (hardEnds.has(line.to + 1)) continue;
    const next = doc.line(n + 1);
    const lead = next.text.length - next.text.replace(/^[ \t>]+/, '').length;
    out.push(softBreak.range(line.to, next.from + lead));
  }
}

function buildTables(state: EditorState, windows: Win[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  const done = new Set<number>();
  let nodes = 0;
  const tree = syntaxTree(state);
  // The table with the cell editor stays rendered while the caret is in it.
  const editedTable = state.field(cellEdit, false)?.table ?? -1;
  for (const w of windows) {
    tree.iterate({
      from: w.from,
      to: w.to,
      enter: (ref) => {
        nodes++;
        if (ref.name === 'Table' || ref.name === 'BlockMath' || ref.name === 'FencedCode' || ref.name === 'HTMLBlock') {
          if (!done.has(ref.from) && ((ref.name === 'Table' && ref.from === editedTable) || !touches(state, ref.from, ref.to))) {
            const deco = blockWidget(state, ref.node);
            if (deco) out.push(deco.range(ref.from, ref.to));
          }
          done.add(ref.from);
          return false;
        }
        if (ref.name === 'Paragraph') {
          if (!done.has(ref.from)) {
            const deco = features.drawio && !touches(state, ref.from, ref.to) ? drawioWidget(state, ref.node) : null;
            if (deco) out.push(deco.range(ref.from, ref.to));
            else if (!features.softBreaks) softBreakDecorations(state, ref.node, out);
          }
          done.add(ref.from);
          return false;
        }
        // Block widgets are top level or inside lists and quotes only.
        return ref.name === 'Document' || ref.name === 'BulletList' || ref.name === 'OrderedList' || ref.name === 'ListItem' || ref.name === 'Blockquote';
      },
    });
  }
  stats.tableBuilds++;
  stats.lastTableNodes = nodes;
  stats.maxTableNodes = Math.max(stats.maxTableNodes, nodes);
  return Decoration.set(out, true);
}

function windowsFor(state: EditorState, win: Win): Win[] {
  const head = state.selection.main.head;
  const sel = around(state, head, head);
  return sel.to < win.from || sel.from > win.to ? [win, sel].sort((a, b) => a.from - b.from) : [{ from: Math.min(win.from, sel.from), to: Math.max(win.to, sel.to) }];
}

export const tableField = StateField.define<TableState>({
  create(state) {
    const win = around(state, 0, Math.min(state.doc.length, 3000));
    return { win, decos: buildTables(state, windowsFor(state, win)), gen: generation };
  },
  update(value, tr) {
    let win = value.win;
    let changed = false;
    let widgetsChanged = false;
    for (const e of tr.effects) {
      if (e.is(setWindow)) {
        win = e.value;
        changed = true;
      }
      if (e.is(refresh)) changed = true;
      if (e.is(openCellEdit) || e.is(closeCellEdit) || e.is(setColumnWidth)) widgetsChanged = true;
    }
    if (!changed && tr.docChanged) {
      win = { from: tr.changes.mapPos(win.from, -1), to: tr.changes.mapPos(win.to, 1) };
    }
    if (changed || widgetsChanged || tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) {
      return { win, decos: buildTables(tr.state, windowsFor(tr.state, win)), gen: generation };
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});

/**
 * `state` with its block widgets rebuilt when they were built with older render settings, else
 * `state`. For a state that the view is about to show (`setState`): the view then never draws the
 * old widgets (a widget of a feature that is off would load its chunk).
 */
export function withCurrentSettings(state: EditorState): EditorState {
  const field = state.field(tableField, false);
  return field && field.gen !== generation ? state.update({ effects: refresh.of(null) }).state : state;
}

/**
 * Sends the viewport (+ margin) to the block field when it leaves the current window, and a
 * refresh when the field was built with older render settings (a state activated after a change).
 */
const windowPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      this.check();
    }
    update(u: ViewUpdate): void {
      if (u.viewportChanged || u.docChanged) this.check();
    }
    check(): void {
      // No dispatch during an update: post it.
      queueMicrotask(() => {
        const { view } = this;
        const field = view.state.field(tableField, false);
        if (!field) return;
        if (field.gen !== generation) view.dispatch({ effects: refresh.of(null) });
        const { from, to } = view.viewport;
        if (from >= field.win.from && to <= field.win.to) return;
        view.dispatch({ effects: setWindow.of(around(view.state, from, to)) });
      });
    }
  },
);

/* ---------- Cell editor: a text field in a rendered table cell that edits the cell source ---------- */

/** The cell with the cell editor and the source range [from, to) its field edits (the cell content without its padding). */
interface CellEditTarget {
  /** Start of the table. */
  table: number;
  row: number;
  column: number;
  from: number;
  to: number;
  /** The edit shows in the cell popup; fixed when it opens. */
  popup: boolean;
}

interface CellEdit extends CellEditTarget {
  /** Increases when a change that does not come from the field changes [from, to): the field then shows the document again. */
  version: number;
}

const openCellEdit = StateEffect.define<CellEditTarget>();
const closeCellEdit = StateEffect.define<null>();
/** A change typed in the cell editor. */
const cellEditInput = Annotation.define<boolean>();

/** The `Table` node around `pos`, or null. */
function tableAt(state: EditorState, pos: number): SyntaxNode | null {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) if (node.name === 'Table') return node;
  return null;
}

/**
 * `edit` after the changes of `tr`; null when its table is gone or the cell is outside the table.
 * A change that does not come from the field can move the cell (a row inserted above): its row and
 * column are then read again at the mapped range.
 */
function mapCellEdit(edit: CellEdit, tr: Transaction): CellEdit | null {
  const table = tableAt(tr.state, tr.changes.mapPos(edit.table, 1));
  if (!table) return null;
  const model = modelOf(tr.state, table, tr.state.doc.sliceString(table.from, table.to));
  const from = tr.changes.mapPos(edit.from, -1);
  const typed = tr.annotation(cellEditInput) === true;
  if (!typed && (from < table.from || from > table.to)) return null;
  const cell = typed ? { row: edit.row, column: edit.column } : cellAt(model, from - table.from);
  if (cell.row >= model.rows.length || cell.column >= model.columns) return null;
  const external = !typed && tr.changes.touchesRange(edit.from, edit.to) !== false;
  return {
    table: table.from,
    row: cell.row,
    column: cell.column,
    from,
    to: tr.changes.mapPos(edit.to, 1),
    popup: edit.popup,
    version: external ? edit.version + 1 : edit.version,
  };
}

const cellEdit = StateField.define<CellEdit | null>({
  create: () => null,
  update(value, tr) {
    let next = value && tr.docChanged ? mapCellEdit(value, tr) : value;
    for (const e of tr.effects) {
      if (e.is(openCellEdit)) next = { ...e.value, version: next?.version ?? 0 };
      if (e.is(closeCellEdit)) next = null;
    }
    return next;
  },
});

/** True while the table cell editor is open. */
export function cellEditorOpen(state: EditorState): boolean {
  return state.field(cellEdit, false) != null;
}

/* ---------- Column widths set with the pointer: page memory only, the document does not change ---------- */

/**
 * Widths of the columns of the table at `table` (its start); `null` = the column is not resized.
 * `pending`: a column move sent to the IDE, applied to the widths once the table shows it.
 */
interface TableWidths {
  table: number;
  widths: readonly (number | null)[];
  pending: PendingColumnMove | null;
}

interface ColumnWidth {
  table: number;
  columns: number;
  column: number;
  width: number;
}

/** A column move sent to the IDE: the cell texts (by row) and the source length of the table when it was sent. */
interface PendingColumnMove {
  column: number;
  target: number;
  cells: readonly (readonly string[])[];
  length: number;
}

/** A column of the table at `table` sent to the IDE to move. */
interface ColumnWidthMove extends PendingColumnMove {
  table: number;
}

const setColumnWidth = StateEffect.define<ColumnWidth>();
const moveColumnWidth = StateEffect.define<ColumnWidthMove>();

/** Source text of the cells of `table` by row, without padding. */
function cellTexts(state: EditorState, table: SyntaxNode): string[][] {
  const model = modelOf(state, table, state.doc.sliceString(table.from, table.to));
  const rows: string[][] = [];
  for (const row of model.rows) {
    const texts: string[] = [];
    for (const cell of row.cells) texts.push(state.doc.sliceString(table.from + cell.pos, table.from + cell.end).trim());
    rows.push(texts);
  }
  return rows;
}

/** `items` with the item at `column` moved to `target`. */
function movedItems<T>(items: readonly T[], column: number, target: number): T[] {
  const next = items.slice();
  const moved = next.splice(column, 1);
  next.splice(target, 0, ...moved);
  return next;
}

function sameTexts(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True when every row of `table` is the one of `move` with its column moved. */
function showsMove(state: EditorState, table: SyntaxNode, move: PendingColumnMove): boolean {
  const rows = cellTexts(state, table);
  if (rows.length !== move.cells.length) return false;
  for (let r = 0; r < rows.length; r++) {
    if (!sameTexts(rows[r] as string[], movedItems(move.cells[r] as readonly string[], move.column, move.target))) return false;
  }
  return true;
}

/**
 * `entry` after the changes of `tr`, at the new table start; null when its table is gone. A change
 * of a table with a pending move ends the move: the widths move only when its cells show it.
 */
function mapTableWidths(entry: TableWidths, tr: Transaction): TableWidths | null {
  const table = tableAt(tr.state, tr.changes.mapPos(entry.table, 1));
  if (!table) return null;
  const { pending } = entry;
  if (!pending || !tr.changes.touchesRange(entry.table, entry.table + pending.length)) return { table: table.from, widths: entry.widths, pending };
  const widths = showsMove(tr.state, table, pending) ? movedItems(entry.widths, pending.column, pending.target) : entry.widths;
  return { table: table.from, widths, pending: null };
}

/** The entries whose table is still there after the changes of `tr`. */
function mapColumnWidths(value: readonly TableWidths[], tr: Transaction): TableWidths[] {
  const next: TableWidths[] = [];
  for (const entry of value) {
    const mapped = mapTableWidths(entry, tr);
    if (mapped) next.push(mapped);
  }
  return next;
}

function indexOfTable(value: readonly TableWidths[], table: number): number {
  for (let i = 0; i < value.length; i++) if ((value[i] as TableWidths).table === table) return i;
  return -1;
}

/** `value` with the entry of `table` replaced by `entry`, or with `entry` added. */
function withEntry(value: readonly TableWidths[], index: number, entry: TableWidths): TableWidths[] {
  const next = value.slice();
  if (index < 0) next.push(entry);
  else next[index] = entry;
  return next;
}

/** `value` with the width of one column set; widths kept for another column count are dropped. */
function withColumnWidth(value: readonly TableWidths[], change: ColumnWidth): TableWidths[] {
  const index = indexOfTable(value, change.table);
  const old = index < 0 ? null : (value[index] as TableWidths);
  const kept = old !== null && old.widths.length === change.columns;
  const widths = old && kept ? old.widths.slice() : new Array<number | null>(change.columns).fill(null);
  widths[change.column] = change.width;
  return withEntry(value, index, { table: change.table, widths, pending: old && kept ? old.pending : null });
}

/** `value` with `move` waiting for the IDE change of its table; it replaces an earlier one. */
function withPendingMove(value: readonly TableWidths[], move: ColumnWidthMove): readonly TableWidths[] {
  const index = indexOfTable(value, move.table);
  if (index < 0) return value;
  const pending = { column: move.column, target: move.target, cells: move.cells, length: move.length };
  return withEntry(value, index, { table: move.table, widths: (value[index] as TableWidths).widths, pending });
}

const columnWidths = StateField.define<readonly TableWidths[]>({
  create: () => [],
  update(value, tr) {
    let next = value.length > 0 && tr.docChanged ? mapColumnWidths(value, tr) : value;
    for (const e of tr.effects) {
      if (e.is(setColumnWidth)) next = withColumnWidth(next, e.value);
      if (e.is(moveColumnWidth)) next = withPendingMove(next, e.value);
    }
    return next;
  },
});

/** Column widths of the table at `table`; null when none is resized or the column count changed since. */
function widthsOf(state: EditorState, table: number, columns: number): readonly (number | null)[] | null {
  const value = state.field(columnWidths, false);
  const index = value ? indexOfTable(value, table) : -1;
  if (!value || index < 0) return null;
  const widths = (value[index] as TableWidths).widths;
  return widths.length === columns ? widths : null;
}

/** The page's command sender (`livePreview` argument), for keys handled inside a widget. */
const pageCommand = Facet.define<(c: Command) => void, ((c: Command) => void) | null>({ combine: (values) => values[0] ?? null });

const MAC = /Mac/.test(navigator.platform);

/** Range math of the cell editor for one cell of a rendered table. */
class CellEditor {
  constructor(
    readonly view: EditorView,
    /** Start of the table. */
    readonly table: number,
    readonly row: number,
    readonly column: number,
  ) {}

  /** The editor of the open cell editor, or null. */
  static of(view: EditorView): CellEditor | null {
    const edit = view.state.field(cellEdit, false);
    return edit ? new CellEditor(view, edit.table, edit.row, edit.column) : null;
  }

  /** Opens the field in the cell (or the cell popup), with the caret at the cell source; false when the table has no such cell. */
  open(popup: boolean): boolean {
    const { state } = this.view;
    const node = tableAt(state, this.table);
    if (!node || node.from !== this.table) return false;
    const cell = modelOf(state, node, state.doc.sliceString(node.from, node.to)).rows[this.row]?.cells[this.column];
    if (!cell) return false;
    const content = this.content(this.table + cell.pos, this.table + cell.end);
    this.view.dispatch({ selection: { anchor: this.table + cell.pos }, effects: openCellEdit.of(this.target(content.from, content.to, popup)) });
    return true;
  }

  /** Writes the field value into the cell: unescaped pipes escaped, a closing pipe never escaped. */
  input(field: HTMLTextAreaElement): void {
    const edit = this.view.state.field(cellEdit, false);
    // The cell popup writes the cell only on save: its field changes alone.
    if (!edit || edit.popup) return;
    const text = escapedValue(field);
    const insert = cellInsert(this.view.state, edit, text);
    // An empty cell that got a space on each side: the field edits the text between them.
    const padded = edit.from === edit.to && insert !== text;
    this.write(edit.from, edit.to, insert, padded ? this.target(edit.from + 1, edit.from + 1 + text.length, edit.popup) : null);
  }

  /** Writes `text` into the cell and closes the edit; writes nothing when unchanged or changed outside the popup. */
  save(text: string, openText: string, openVersion: number): void {
    const { state } = this.view;
    const edit = state.field(cellEdit, false);
    const node = tableAt(state, this.table);
    if (!edit || !node || text === openText || edit.version !== openVersion) {
      this.close();
      return;
    }
    const changes = state.changes({ from: edit.from, to: edit.to, insert: cellInsert(state, edit, popupSource(text, htmlEnabled())) });
    this.view.dispatch({
      changes,
      selection: { anchor: changes.mapPos(this.caretOutside(node), 1) },
      effects: closeCellEdit.of(null),
      userEvent: 'input.type',
      annotations: cellEditInput.of(true),
    });
  }

  /** Opens the field in the cell that `key` moves to; closes it when the key moves out of the table. */
  move(key: CellMoveKey): void {
    const { state } = this.view;
    const node = tableAt(state, this.table);
    const model = node ? modelOf(state, node, state.doc.sliceString(node.from, node.to)) : null;
    const cell = model ? movedCell(model, this.row, this.column, key) : null;
    if (cell && new CellEditor(this.view, this.table, cell.row, cell.column).open(false)) return;
    closeFromField(this.view);
  }

  /** Closes the field; the caret goes out of the table, so the table stays rendered. */
  close(): void {
    const { state } = this.view;
    const node = tableAt(state, this.table);
    this.view.dispatch({ selection: { anchor: node ? this.caretOutside(node) : state.selection.main.head }, effects: closeCellEdit.of(null) });
  }

  /** Start of the line after the table; when the table ends the document, end of the line above it (document start when there is none). */
  private caretOutside(table: SyntaxNode): number {
    const { doc } = this.view.state;
    const last = doc.lineAt(table.to);
    if (last.number < doc.lines) return doc.line(last.number + 1).from;
    const first = doc.lineAt(table.from);
    return first.number > 1 ? doc.line(first.number - 1).to : 0;
  }

  /** [from, to) without its leading and trailing whitespace. */
  private content(from: number, to: number): { from: number; to: number } {
    const text = this.view.state.doc.sliceString(from, to);
    const start = text.length - text.trimStart().length;
    const end = text.trimEnd().length;
    return end > start ? { from: from + start, to: from + end } : { from, to: from };
  }

  private target(from: number, to: number, popup: boolean): CellEditTarget {
    return { table: this.table, row: this.row, column: this.column, from, to, popup };
  }

  /** One change of the cell content; `range` = the new content range when it is not the mapped one. */
  private write(from: number, to: number, insert: string, range: CellEditTarget | null): void {
    this.view.dispatch({
      changes: { from, to, insert },
      userEvent: 'input.type',
      annotations: cellEditInput.of(true),
      effects: range ? openCellEdit.of(range) : [],
    });
  }
}

/** The source written for `text` in the range of `edit`: a closing pipe never escaped. */
function cellInsert(state: EditorState, edit: CellEditTarget, text: string): string {
  const beforePipe = state.doc.sliceString(edit.to, edit.to + 1) === '|';
  // An empty cell with no space before its closing pipe: one space on each side of the text.
  if (edit.from === edit.to && beforePipe && text) return ` ${text} `;
  return beforePipe && endsWithEscape(text) ? `${text} ` : text;
}

/** The cell source for the popup text: line breaks as `<br>` (HTML on) or spaces, pipes escaped. */
function popupSource(text: string, html: boolean): string {
  return escapeCellPipes(text.replace(/\n/g, html ? '<br>' : ' '));
}

/** The cell source of `edit` with its `<br>` line breaks as newlines. */
function popupText(state: EditorState, edit: CellEdit): string {
  const node = tableAt(state, edit.table);
  const cell = node ? modelOf(state, node, state.doc.sliceString(node.from, node.to)).rows[edit.row]?.cells[edit.column] : undefined;
  let text = '';
  let at = edit.from;
  for (const lineBreak of cell?.breaks ?? []) {
    const from = edit.table + lineBreak.from;
    const to = edit.table + lineBreak.to;
    if (from < at || to > edit.to) continue;
    text += `${state.doc.sliceString(at, from)}\n`;
    at = to;
  }
  return text + state.doc.sliceString(at, edit.to);
}

/** A table cell holds one line: each line break becomes a space. */
function singleLine(value: string): string {
  return value.replace(/\n/g, ' ');
}

/** The field value on one line with its pipes escaped; when this changed it, the field shows the result and the caret stays after the typed text. */
function escapedValue(field: HTMLTextAreaElement): string {
  const value = field.value;
  const text = escapeCellPipes(singleLine(value));
  if (text !== value) {
    const caret = escapeCellPipes(singleLine(value.slice(0, field.selectionEnd ?? value.length))).length;
    field.value = text;
    field.setSelectionRange(caret, caret);
  }
  return text;
}

/** Text of the open cell editor's range. */
function cellEditText(view: EditorView): string {
  const edit = view.state.field(cellEdit, false);
  return edit ? view.state.doc.sliceString(edit.from, edit.to) : '';
}

/** The field's text and selection when a dead key starts a composition. */
interface DeadKeySelection {
  value: string;
  start: number;
  end: number;
  direction: 'forward' | 'backward' | 'none';
}

const deadKeySelections = new WeakMap<HTMLTextAreaElement, DeadKeySelection>();

/** The cell editor's text field, with the text of its range; focused once it is in the page, caret at the end. */
function cellField(view: EditorView): HTMLTextAreaElement {
  const field = document.createElement('textarea');
  field.className = CELL_EDITOR;
  field.value = cellEditText(view);
  listenForFormats(view, field);
  field.addEventListener('input', () => CellEditor.of(view)?.input(field));
  field.addEventListener('keydown', (event) => onCellFieldKey(view, event));
  field.addEventListener('blur', () => setTimeout(() => closeWhenFocusLeft(view), 0));
  queueMicrotask(() => focusField(field));
  return field;
}

/** Palette and wrap-char listeners shared by the inline field and the popup field. */
function listenForFormats(view: EditorView, field: HTMLTextAreaElement): void {
  field.addEventListener('beforeinput', (event) => onCellFieldBeforeInput(view, field, event));
  field.addEventListener('keydown', (event) => rememberDeadKeySelection(field, event));
  field.addEventListener('compositionend', (event) => onCellFieldCompositionEnd(view, field, event));
  field.addEventListener('select', () => updateCellPalette(view, field));
  field.addEventListener('keyup', () => updateCellPalette(view, field));
  field.addEventListener('mouseup', () => updateCellPalette(view, field));
}

function updateCellPalette(view: EditorView, field: HTMLTextAreaElement): void {
  view.plugin(cellPalette)?.check(field);
}

/** Writes a format edit of the field value into the field and the cell; the edit's selection is kept. */
function applyCellFormat(view: EditorView, field: HTMLTextAreaElement, edit: FormatEdit): void {
  if (inCellPopup(field)) {
    insertInPopup(field, formattedValue(field.value, edit));
  } else {
    for (let index = edit.changes.length - 1; index >= 0; index--) {
      const change = edit.changes[index] as FormatEdit['changes'][number];
      field.setRangeText(change.insert, change.from, change.to);
    }
  }
  field.setSelectionRange(Math.min(edit.anchor, edit.head), Math.max(edit.anchor, edit.head), edit.anchor > edit.head ? 'backward' : 'forward');
  CellEditor.of(view)?.input(field);
}

/** `value` with the changes of `edit`. */
function formattedValue(value: string, edit: FormatEdit): string {
  let result = value;
  for (let index = edit.changes.length - 1; index >= 0; index--) {
    const change = edit.changes[index] as FormatEdit['changes'][number];
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

function inCellPopup(field: HTMLTextAreaElement): boolean {
  return field.parentElement?.classList.contains(CELL_POPUP) === true;
}

/** Sets the field value: in the popup, as one browser edit of the changed part, so the field's own undo restores it. */
function setCellFieldValue(field: HTMLTextAreaElement, value: string): void {
  if (inCellPopup(field)) insertInPopup(field, value);
  else field.value = value;
}

/** Replaces the part of the popup field that differs from `value` with one recorded `insertText`. */
function insertInPopup(field: HTMLTextAreaElement, value: string): void {
  const old = field.value;
  const shortest = Math.min(old.length, value.length);
  let prefix = 0;
  while (prefix < shortest && old.charCodeAt(prefix) === value.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (suffix < shortest - prefix && old.charCodeAt(old.length - 1 - suffix) === value.charCodeAt(value.length - 1 - suffix)) suffix++;
  if (document.activeElement !== field) field.focus({ preventScroll: true });
  field.setSelectionRange(prefix, old.length - suffix);
  const insert = value.slice(prefix, value.length - suffix);
  document.execCommand(insert === '' ? 'delete' : 'insertText', false, insert);
}

function fieldAnchor(field: HTMLTextAreaElement): number {
  return field.selectionDirection === 'backward' ? field.selectionEnd : field.selectionStart;
}

function fieldHead(field: HTMLTextAreaElement): number {
  return field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
}

/** A span renders only with both tags on one line. */
function selectionHasLineFeed(field: HTMLTextAreaElement): boolean {
  const lineFeed = field.value.indexOf('\n', field.selectionStart);
  return lineFeed !== -1 && lineFeed < field.selectionEnd;
}

function settingToggled(update: ViewUpdate): boolean {
  for (const transaction of update.transactions) {
    for (const effect of transaction.effects) {
      if (effect.is(formatPaletteToggled)) return true;
    }
  }
  return false;
}

/** A selection in a rendered table cell while no cell editor is open (waiting for a double-click). */
interface RenderedCellSelection {
  td: HTMLElement;
  /** Rendered text of the cell. */
  rendered: string;
  selected: string;
  /** Offset of the selection start in `rendered`. */
  start: number;
  backward: boolean;
}

/** A button click to apply once the cell editor of a rendered selection is open. */
type PaletteAction = { format: RangeFormat } | { color: string };

/** The rendered text of a table cell: its content before the hover buttons. */
function renderedCellText(td: HTMLElement): string {
  let text = '';
  for (let node = td.firstChild; node && !(node instanceof HTMLElement && node.classList.contains(TABLE_BUTTON)); node = node.nextSibling) text += node.textContent ?? '';
  return text;
}

/** The rendered table cell that holds `node`, or null. */
function renderedCellOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>('.md-table-wrap [data-row]') ?? null;
}

/** The browser selection when it is not empty and lies in one rendered table cell of `view`, or null. */
function renderedCellSelection(view: EditorView): RenderedCellSelection | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const td = renderedCellOf(selection.anchorNode);
  if (!td || td !== renderedCellOf(selection.focusNode)) return null;
  if (!widgetCell(view, td)) return null;
  const range = selection.getRangeAt(0);
  const before = document.createRange();
  before.setStart(td, 0);
  before.setEnd(range.startContainer, range.startOffset);
  return {
    td,
    rendered: renderedCellText(td),
    selected: range.toString(),
    start: before.toString().length,
    backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
  };
}

/**
 * Start of the selected text in the cell source, or -1. Same text: the same offset. Else the
 * occurrence of the selected text in the source with the same index as in the rendered text.
 */
function sourceStart(selection: RenderedCellSelection, source: string): number {
  if (source === selection.rendered) return selection.start;
  let occurrence = 0;
  for (let index = selection.rendered.indexOf(selection.selected); index !== -1 && index < selection.start; index = selection.rendered.indexOf(selection.selected, index + 1)) occurrence++;
  let found = source.indexOf(selection.selected);
  for (; found !== -1 && occurrence > 0; occurrence--) found = source.indexOf(selection.selected, found + 1);
  return found;
}

/**
 * The format palette of the cell editor: inline buttons only, above the top of the field while its
 * selection is not empty. Built at its first use; a scroll hides it until the next selection check.
 * Waiting for a double-click, a mouse selection in a rendered cell also shows it: a click opens the
 * cell editor, selects the matching source text in it, then applies the format.
 */
class CellPalette implements InlineFormatter {
  private dom: HTMLElement | null = null;
  private colorControl: ColorControl | null = null;
  private field: HTMLTextAreaElement | null = null;
  private rendered: RenderedCellSelection | null = null;
  private row = -1;
  private column = -1;

  constructor(readonly view: EditorView) {
    view.scrollDOM.addEventListener('scroll', this, { passive: true });
    view.dom.addEventListener('mouseup', this);
  }

  /**
   * A scroll of the editor hides the palette; a mouseup or a selection change checks a rendered cell
   * selection, except while the palette itself is used (its color panel takes the focus).
   */
  handleEvent(event: Event): void {
    if (event.type === 'scroll') this.hide();
    else if (event.type === 'mouseup') {
      if (!(event.target instanceof Node && this.dom?.contains(event.target))) this.checkRendered();
    } else if (!this.dom?.contains(document.activeElement)) this.checkRendered();
  }

  /** Shows the palette above `field` when its selection is not empty, else hides it. */
  check(field: HTMLTextAreaElement): void {
    const edit = this.view.state.field(cellEdit, false);
    if (!edit || !formatPaletteEnabled() || field.selectionStart === field.selectionEnd) {
      this.hide();
      return;
    }
    this.forgetRendered();
    this.field = field;
    this.row = edit.row;
    this.column = edit.column;
    this.show(field, selectionHasLineFeed(field));
  }

  /** The palette closes with the cell editor and when the editor moves to another cell. */
  update(update: ViewUpdate): void {
    if (this.rendered !== null) {
      if (update.state.readOnly || cellEditorOpen(update.state) || settingToggled(update)) this.checkRendered();
      return;
    }
    if (this.field === null) return;
    const edit = update.state.field(cellEdit, false);
    if (!edit || edit.row !== this.row || edit.column !== this.column) this.hide();
    else if (settingToggled(update)) this.check(this.field);
  }

  format(format: RangeFormat): void {
    const field = this.field;
    if (field === null) {
      this.openRendered({ format });
      return;
    }
    applyCellFormat(this.view, field, rangeEdit(field.value, fieldAnchor(field), fieldHead(field), format));
    this.check(field);
  }

  color(color: string): void {
    const field = this.field;
    if (field === null) {
      this.openRendered({ color });
      return;
    }
    applyCellFormat(this.view, field, setColor(field.value, fieldAnchor(field), fieldHead(field), color));
    field.focus();
    this.check(field);
  }

  focus(): void {
    this.field?.focus();
  }

  destroy(): void {
    this.view.scrollDOM.removeEventListener('scroll', this);
    this.view.dom.removeEventListener('mouseup', this);
    document.removeEventListener('selectionchange', this);
    this.dom?.remove();
  }

  /** Shows the palette for a selection in a rendered cell, else hides a palette shown for one. */
  private checkRendered(): void {
    const { state } = this.view;
    const selection = formatPaletteEnabled() && !state.readOnly && !cellEditorOpen(state) ? renderedCellSelection(this.view) : null;
    if (selection === null) {
      if (this.rendered !== null) this.hide();
      return;
    }
    if (this.rendered === null) document.addEventListener('selectionchange', this);
    this.field = null;
    this.rendered = selection;
    this.show(selection.td, selection.selected.includes('\n'));
  }

  /** Starts the edit, opens the cell editor of the rendered selection, then applies `action` to the matching source text. */
  private openRendered(action: PaletteAction): void {
    const selection = this.rendered;
    if (selection === null) return;
    this.hide();
    // The table may have moved since the selection: its position is read again.
    const cell = widgetCell(this.view, selection.td);
    if (cell === null || !new CellEditor(this.view, cell.from, cell.row, cell.column).open(false)) return;
    this.view.state.facet(startDoubleClickEdit)?.(this.view);
    // After the field's own focus, which puts the caret at its end.
    queueMicrotask(() => this.applyRendered(selection, action));
  }

  private applyRendered(selection: RenderedCellSelection, action: PaletteAction): void {
    const field = this.view.dom.querySelector<HTMLTextAreaElement>(`td .${CELL_EDITOR}`);
    if (field === null) return;
    const start = sourceStart(selection, field.value);
    if (start === -1) return;
    field.setSelectionRange(start, start + selection.selected.length, selection.backward ? 'backward' : 'forward');
    this.check(field);
    if ('format' in action) this.format(action.format);
    else this.color(action.color);
  }

  /** Shows the palette above `target`; the Color button is hidden when html is off or the selection has a line feed. */
  private show(target: HTMLElement, lineFeed: boolean): void {
    const dom = this.dom ?? this.build();
    (this.colorControl as ColorControl).dom.hidden = !htmlEnabled() || lineFeed;
    const targetBox = target.getBoundingClientRect();
    const box = this.view.dom.getBoundingClientRect();
    dom.style.left = `${targetBox.left - box.left}px`;
    dom.style.top = `${targetBox.top - box.top}px`;
    dom.hidden = false;
  }

  private build(): HTMLElement {
    const dom = document.createElement('div');
    dom.className = `md-format-palette ${CELL_PALETTE}`;
    appendInlineButtons(dom, this);
    this.colorControl = new ColorControl(this);
    dom.appendChild(this.colorControl.dom);
    this.view.dom.appendChild(dom);
    this.dom = dom;
    return dom;
  }

  private forgetRendered(): void {
    if (this.rendered === null) return;
    this.rendered = null;
    document.removeEventListener('selectionchange', this);
  }

  private hide(): void {
    this.field = null;
    this.forgetRendered();
    if (this.dom === null || this.dom.hidden) return;
    this.dom.hidden = true;
    (this.colorControl as ColorControl).closePanel();
  }
}

const cellPalette = ViewPlugin.fromClass(CellPalette);

/** Position of the cell popup in the content of `view.scrollDOM`. */
interface PopupPosition {
  left: number;
  top: number;
  fieldWidth: number;
}

/**
 * The cell popup: a text field below the edited cell (above it when there is no room) and an OK
 * button. The document does not change while it is open: OK writes the cell once, Enter adds a line break, Escape
 * or a pointer down outside discards the text. Scroll and focus loss keep it open.
 */
class CellPopup {
  private dom: HTMLElement | null = null;
  private field: HTMLTextAreaElement | null = null;
  private openText = '';
  private openVersion = -1;
  /** The current pointer down closed the popup: that click opens no cell editor. */
  clickConsumed = false;

  constructor(readonly view: EditorView) {}

  /** Shows the popup when a popup edit opens; hides it when the edit closes. */
  update(update: ViewUpdate): void {
    const edit = update.state.field(cellEdit, false);
    if (!edit?.popup) this.hide();
    else if (hasEffect(update, openCellEdit)) this.show(edit);
  }

  /** Writes the field text into the cell (unless unchanged or changed outside); the editor gets the focus. */
  save(): void {
    if (this.field === null) return;
    CellEditor.of(this.view)?.save(this.field.value, this.openText, this.openVersion);
    this.view.focus();
  }

  discardFromClick(): void {
    CellEditor.of(this.view)?.close();
    this.clickConsumed = true;
  }

  /** The IDE undo or redo while the field has the focus: the field undoes or redoes its own text; false otherwise. */
  history(redo: boolean): boolean {
    if (this.field === null || document.activeElement !== this.field) return false;
    document.execCommand(redo ? 'redo' : 'undo');
    return true;
  }

  destroy(): void {
    this.dom?.remove();
  }

  private show(edit: CellEdit): void {
    const field = this.field ?? this.build();
    this.openText = popupText(this.view.state, edit);
    this.openVersion = edit.version;
    field.value = this.openText;
    const dom = this.dom as HTMLElement;
    // Laid out and focusable but invisible until placed: the focus comes before the measure write.
    dom.style.opacity = '0';
    dom.style.pointerEvents = 'none';
    dom.hidden = false;
    this.view.requestMeasure({ key: this, read: () => this.position(), write: (position) => this.place(position) });
    // After the focus calls of the click or double-click that opened it.
    queueMicrotask(() => focusField(field));
  }

  private hide(): void {
    if (this.dom !== null) this.dom.hidden = true;
  }

  private build(): HTMLTextAreaElement {
    const dom = document.createElement('div');
    dom.className = CELL_POPUP;
    const field = document.createElement('textarea');
    field.className = CELL_EDITOR;
    field.addEventListener('keydown', (event) => this.onKey(event));
    listenForFormats(this.view, field);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'OK';
    button.addEventListener('mousedown', keepEditorFocus);
    button.addEventListener('click', () => this.save());
    dom.append(field, button);
    this.view.scrollDOM.appendChild(dom);
    this.dom = dom;
    this.field = field;
    return field;
  }

  /** Escape discards; other keys, Enter included, stay in the field (no editor keymap). */
  private onKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeFromField(this.view);
  }

  /** Below the edited cell, above it when the popup would end below the visible scroller; as wide as the cell, within the scroller width. */
  private position(): PopupPosition | null {
    const edit = this.view.state.field(cellEdit, false);
    const td = edit?.popup ? editedCell(this.view, edit) : null;
    if (td === null || this.dom === null || this.field === null) return null;
    const scroller = this.view.scrollDOM;
    const box = scroller.getBoundingClientRect();
    const cell = td.getBoundingClientRect();
    const chrome = this.dom.offsetWidth - this.field.offsetWidth;
    const minWidth = chrome + parseFloat(getComputedStyle(this.field).minWidth);
    const width = Math.min(Math.max(cell.width, minWidth), scroller.clientWidth - 16);
    const height = this.dom.offsetHeight;
    const top = cell.bottom + height > box.bottom ? cell.top - height : cell.bottom;
    const left = Math.max(0, Math.min(cell.left - box.left, scroller.clientWidth - width));
    return { left: left + scroller.scrollLeft, top: top - box.top + scroller.scrollTop, fieldWidth: width - chrome };
  }

  private place(position: PopupPosition | null): void {
    if (position === null || this.dom === null) return;
    this.dom.style.left = `${position.left}px`;
    this.dom.style.top = `${position.top}px`;
    if (this.field !== null) this.field.style.width = `${position.fieldWidth}px`;
    this.dom.style.opacity = '';
    this.dom.style.pointerEvents = '';
    // A selection made before the move placed the palette at the old place.
    if (this.field !== null) updateCellPalette(this.view, this.field);
  }
}

const cellPopup = ViewPlugin.fromClass(CellPopup);

/** The IDE undo or redo while the cell popup's field has the focus: the field undoes or redoes its text; false otherwise. */
export function cellPopupHistory(view: EditorView, redo: boolean): boolean {
  return view.plugin(cellPopup)?.history(redo) ?? false;
}

/** The rendered cell of `edit` in its table widget, or null. */
function editedCell(view: EditorView, edit: CellEdit): HTMLElement | null {
  for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>('.md-table-wrap')) {
    if (view.posAtDOM(wrap) === edit.table) return wrap.querySelector<HTMLElement>(`[data-row="${edit.row}"][data-col="${edit.column}"]`);
  }
  return null;
}

function focusField(field: HTMLTextAreaElement): void {
  if (!field.isConnected) return;
  field.focus({ preventScroll: true });
  field.setSelectionRange(field.value.length, field.value.length);
}

/** A change from outside the field changed its range: the field shows the document, caret kept where it can be. */
function resetCellField(view: EditorView, td: HTMLElement): void {
  const field = td.querySelector<HTMLTextAreaElement>(`.${CELL_EDITOR}`);
  if (!field) return;
  const text = cellEditText(view);
  const caret = Math.min(field.selectionEnd ?? text.length, text.length);
  field.value = text;
  field.setSelectionRange(caret, caret);
}

/** Keys that move the cell editor to another cell. */
type CellMoveKey = 'next' | 'previous' | 'below' | 'above';

interface CellPosition {
  row: number;
  column: number;
}

/** The cell that `key` moves to from (row, column): Tab order goes row by row; null past the table. */
function movedCell(model: TableModel, row: number, column: number, key: CellMoveKey): CellPosition | null {
  let next: CellPosition;
  switch (key) {
    case 'next':
      next = column + 1 < model.columns ? { row, column: column + 1 } : { row: row + 1, column: 0 };
      break;
    case 'previous':
      next = column > 0 ? { row, column: column - 1 } : { row: row - 1, column: model.columns - 1 };
      break;
    case 'below':
      next = { row: row + 1, column };
      break;
    case 'above':
      next = { row: row - 1, column };
      break;
  }
  return next.row >= 0 && next.row < model.rows.length ? next : null;
}

/** The move of a key in the cell editor, or null: Tab, Shift+Tab, Enter, Down and Up without other modifiers. */
function cellMoveKey(event: KeyboardEvent): CellMoveKey | null {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === 'Tab') return event.shiftKey ? 'previous' : 'next';
  if (event.shiftKey) return null;
  if (event.key === 'Enter' || event.key === 'ArrowDown') return 'below';
  if (event.key === 'ArrowUp') return 'above';
  return null;
}

/** Closes the cell editor from a key in its field; the editor gets the focus back. */
function closeFromField(view: EditorView): void {
  CellEditor.of(view)?.close();
  view.focus();
  view.state.facet(endDoubleClickEdit)?.(view);
}

/** A wrap char typed over the selected text goes around it; the text stays selected. */
function onCellFieldBeforeInput(view: EditorView, field: HTMLTextAreaElement, event: InputEvent): void {
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (event.inputType !== 'insertText' || event.isComposing || event.data === null || !isWrapInput(event.data) || start === end) return;
  event.preventDefault();
  const value = field.value;
  setCellFieldValue(field, value.slice(0, start) + event.data + value.slice(start, end) + event.data + value.slice(end));
  field.setSelectionRange(start + 1, end + 1, field.selectionDirection);
  CellEditor.of(view)?.input(field);
}

/** The browser replaces the selection with a dead key's pending char, so the selection is kept until the composition ends. */
function rememberDeadKeySelection(field: HTMLTextAreaElement, event: KeyboardEvent): void {
  if (event.isComposing) return;
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (event.key === 'Dead' && start !== end) {
    deadKeySelections.set(field, { value: field.value, start, end, direction: field.selectionDirection });
  } else {
    deadKeySelections.delete(field);
  }
}

/** A dead-key wrap char committed over the remembered selection goes around its text; the text stays selected. */
function onCellFieldCompositionEnd(view: EditorView, field: HTMLTextAreaElement, event: CompositionEvent): void {
  const selection = deadKeySelections.get(field);
  deadKeySelections.delete(field);
  if (!selection || !isWrapInput(event.data)) return;
  const { value, start, end } = selection;
  if (field.value !== value.slice(0, start) + event.data + value.slice(end)) return;
  setCellFieldValue(field, value.slice(0, start) + event.data + value.slice(start, end) + event.data + value.slice(end));
  field.setSelectionRange(start + 1, end + 1, selection.direction);
  CellEditor.of(view)?.input(field);
}

/** Keys in the cell editor: Escape closes it; Tab, Enter and arrows move it; undo and redo go to the IDE; no other key reaches the editor's keymaps. */
function onCellFieldKey(view: EditorView, event: KeyboardEvent): void {
  event.stopPropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    closeFromField(view);
    return;
  }
  const move = cellMoveKey(event);
  if (move) {
    event.preventDefault();
    CellEditor.of(view)?.move(move);
    return;
  }
  const history = historyCommand(event);
  if (!history) return;
  event.preventDefault();
  view.state.facet(pageCommand)?.({ name: history });
}

/** `undo` or `redo` for Mod-Z, Mod-Shift-Z and Mod-Y (the editor's undo keys); null for other keys. */
function historyCommand(event: KeyboardEvent): 'undo' | 'redo' | null {
  if (!(MAC ? event.metaKey : event.ctrlKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'y') return 'redo';
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return null;
}

/** Focus left the editor (not only the window): the cell editor closes. */
function closeWhenFocusLeft(view: EditorView): void {
  // The cell popup stays open when the focus leaves.
  if (view.state.field(cellEdit, false)?.popup) return;
  if (document.hasFocus() && !view.dom.contains(document.activeElement)) CellEditor.of(view)?.close();
}

/** Opens the cell editor in the rendered table cell of a mouse event; false when there is none. */
export function openCellAtEvent(view: EditorView, event: MouseEvent): boolean {
  if (view.plugin(cellPopup)?.clickConsumed) return false;
  const hit = widgetCell(view, event.target);
  return hit !== null && new CellEditor(view, hit.from, hit.row, hit.column).open(tableCellPopupEnabled());
}

interface TableHit {
  from: number;
  to: number;
  row: number;
  column: number;
  /** Caret position of the cell. */
  pos: number;
}

/** The table cell of the widget under `target`, or null. */
function widgetCell(view: EditorView, target: EventTarget | null): TableHit | null {
  if (!(target instanceof Element)) return null;
  const wrap = target.closest<HTMLElement>('.md-table-wrap');
  const cell = target.closest<HTMLElement>('[data-row]');
  if (!wrap || !cell || !view.contentDOM.contains(wrap)) return null;
  const from = view.posAtDOM(wrap);
  return {
    from,
    to: from + Number(wrap.dataset['length']),
    row: Number(cell.dataset['row']),
    column: Number(cell.dataset['col']),
    pos: from + Number(cell.dataset['pos']),
  };
}

/**
 * The table cell at a mouse event: from the widget (rendered table) or from the source (caret
 * inside the table). For `contextMenu.table`.
 */
export function tableAtEvent(view: EditorView, event: MouseEvent): { from: number; to: number; row: number; column: number } | null {
  const hit = widgetCell(view, event.target);
  if (hit) return { from: hit.from, to: hit.to, row: hit.row, column: hit.column };
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos === null) return null;
  for (let n: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name !== 'Table') continue;
    const source = view.state.doc.sliceString(n.from, n.to);
    return { from: n.from, to: n.to, ...cellAt(modelOf(view.state, n, source), pos - n.from) };
  }
  return null;
}

/** Document position of a mouse event; a rendered table cell maps to its source position, a rendered HTML block to its start. */
export function posAtEvent(view: EditorView, event: MouseEvent): number | null {
  const html = event.target instanceof Element ? event.target.closest<HTMLElement>('.md-html') : null;
  if (html && view.contentDOM.contains(html)) return view.posAtDOM(html);
  return widgetCell(view, event.target)?.pos ?? view.posAtCoords({ x: event.clientX, y: event.clientY });
}

/**
 * A click on a rendered table cell opens the cell editor in it. Read-only or waiting for a
 * double-click: the caret goes to the cell source (the table then shows its source).
 */
function selectCell(view: EditorView, wrap: HTMLElement, target: Element): void {
  // The pointer down of this click closed the cell popup.
  if (view.plugin(cellPopup)?.clickConsumed) return;
  const hit = widgetCell(view, target);
  if (hit && !view.state.readOnly && !view.state.facet(awaitingDoubleClick) && new CellEditor(view, hit.from, hit.row, hit.column).open(tableCellPopupEnabled())) return;
  view.dispatch({ selection: { anchor: hit ? hit.pos : view.posAtDOM(wrap) } });
  view.focus();
}

/** Pointer distance (px) after which a press on a header cell becomes a column drag. */
const DRAG_THRESHOLD = 5;
/** Classes of the cells of the drop column: the dragged column goes before or after it. */
const DROP_BEFORE = 'md-table-drop-before';
const DROP_AFTER = 'md-table-drop-after';
/** Class of the cells of the dragged column. */
const DRAGGED = 'md-table-dragged';
/** Class of the table wrap during a column drag: grabbing cursor. */
const DRAGGING = 'md-table-dragging';

/** The class of the drop column cells: a column dropped on a column to its right goes after it. */
function dropClass(column: number, target: number): string {
  return target > column ? DROP_AFTER : DROP_BEFORE;
}

/**
 * A press on a header cell of a rendered table. A release without movement is a cell click; a
 * drag marks the header cell under the pointer and a drop on another header cell sends
 * `moveColumn`. Escape, a lost pointer or a window blur cancels. The document does not change
 * during the drag.
 */
class HeaderDrag {
  private readonly column: number;
  private readonly startX: number;
  private readonly startY: number;
  private dragging = false;
  private drop: HTMLElement | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly command: (c: Command) => void,
    private readonly wrap: HTMLElement,
    private readonly header: HTMLElement,
    event: MouseEvent,
  ) {
    this.column = Number(header.dataset['col']);
    this.startX = event.clientX;
    this.startY = event.clientY;
  }

  start(): void {
    document.addEventListener('pointermove', this.move);
    document.addEventListener('pointerup', this.release);
    document.addEventListener('keydown', this.key, true);
    document.addEventListener('pointercancel', this.cancel);
    window.addEventListener('blur', this.cancel);
  }

  private readonly move = (event: PointerEvent): void => {
    // Released outside the page (no `pointerup` came): the drag ends without a drop.
    if (event.buttons === 0) {
      this.stop();
      return;
    }
    if (!this.dragging) {
      if (Math.hypot(event.clientX - this.startX, event.clientY - this.startY) <= DRAG_THRESHOLD) return;
      this.dragging = true;
      this.wrap.classList.add(DRAGGING);
      this.toggleColumn(this.column, DRAGGED, true);
    }
    this.mark(this.headerAt(event.target));
  };

  private readonly release = (event: PointerEvent): void => {
    this.stop();
    if (!this.dragging) {
      if (this.header.isConnected) selectCell(this.view, this.wrap, this.header);
      return;
    }
    const drop = this.headerAt(event.target);
    if (!drop || !this.wrap.isConnected) return;
    const target = Number(drop.dataset['col']);
    if (target === this.column) return;
    const from = this.view.posAtDOM(this.wrap);
    const table = tableAt(this.view.state, from);
    if (table) {
      const move = { table: from, column: this.column, target, cells: cellTexts(this.view.state, table), length: table.to - table.from };
      this.view.dispatch({ effects: moveColumnWidth.of(move) });
    }
    this.command(
      tableActionFor(
        { kind: 'moveColumn', index: target, column: this.column },
        { from, to: from + Number(this.wrap.dataset['length']) },
        Number(this.wrap.dataset['rows']),
        Number(this.wrap.dataset['columns']),
      ),
    );
  };

  /** Pointer lost (cancelled, window left): the drag ends without a drop. */
  private readonly cancel = (): void => {
    this.stop();
  };

  private readonly key = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.stop();
  };

  /** The header cell of this table at `target` (not on a button), or null. */
  private headerAt(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element) || target.closest(`.${TABLE_BUTTON}`)) return null;
    const header = target.closest<HTMLElement>('th');
    return header && this.wrap.contains(header) ? header : null;
  }

  /** Marks the column of `header` as the drop column; none for the dragged column itself. */
  private mark(header: HTMLElement | null): void {
    const drop = header && Number(header.dataset['col']) !== this.column ? header : null;
    if (drop === this.drop) return;
    if (this.drop) this.toggleDrop(this.drop, false);
    if (drop) this.toggleDrop(drop, true);
    this.drop = drop;
  }

  private toggleDrop(header: HTMLElement, on: boolean): void {
    const target = Number(header.dataset['col']);
    this.toggleColumn(target, dropClass(this.column, target), on);
  }

  private toggleColumn(column: number, className: string, on: boolean): void {
    const table = this.wrap.querySelector('table');
    if (table) toggleColumnClass(table, column, className, on);
  }

  private stop(): void {
    this.mark(null);
    if (this.dragging) {
      this.wrap.classList.remove(DRAGGING);
      this.toggleColumn(this.column, DRAGGED, false);
    }
    document.removeEventListener('pointermove', this.move);
    document.removeEventListener('pointerup', this.release);
    document.removeEventListener('keydown', this.key, true);
    document.removeEventListener('pointercancel', this.cancel);
    window.removeEventListener('blur', this.cancel);
  }
}

/** Smallest width (px) of a column resized with the pointer. */
const MIN_COLUMN_WIDTH = 24;

/** A press on a resize handle of a writable table starts a column resize; read-only or waiting for a double-click: nothing. */
function startColumnResize(view: EditorView, handle: HTMLElement, event: PointerEvent): void {
  if (event.button !== 0 || view.state.readOnly || view.state.facet(awaitingDoubleClick)) return;
  const header = handle.closest<HTMLElement>('th');
  const table = handle.closest<HTMLTableElement>('table');
  const wrap = handle.closest<HTMLElement>('.md-table-wrap');
  if (!header || !table || !wrap) return;
  event.preventDefault();
  new ColumnResize(view, handle, header, table, wrap, event).start();
}

/**
 * A drag on the resize handle of a header cell: the column cells get the width live (no
 * transaction); the release stores it in `columnWidths`. A cancelled pointer restores the width.
 */
class ColumnResize {
  private readonly column: number;
  private readonly startX: number;
  private readonly startWidth: number;
  private readonly previous: number | null;
  private width: number | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly handle: HTMLElement,
    header: HTMLElement,
    private readonly table: HTMLTableElement,
    private readonly wrap: HTMLElement,
    private readonly event: PointerEvent,
  ) {
    this.column = Number(handle.dataset['col']);
    this.startX = event.clientX;
    this.startWidth = header.getBoundingClientRect().width;
    this.previous = header.classList.contains('md-table-resized') ? parseFloat(header.style.width) : null;
  }

  start(): void {
    this.handle.classList.add(RESIZING);
    highlightResizeColumn(this.handle, true);
    this.handle.setPointerCapture(this.event.pointerId);
    this.handle.addEventListener('pointermove', this.move);
    this.handle.addEventListener('pointerup', this.release);
    this.handle.addEventListener('pointercancel', this.cancel);
    // The handle left the page during the drag (widget rebuilt): no `pointerup` comes. After a `pointerup`, `stop` removed it.
    this.handle.addEventListener('lostpointercapture', this.cancel);
  }

  private readonly move = (event: PointerEvent): void => {
    this.width = Math.max(MIN_COLUMN_WIDTH, Math.round(this.startWidth + event.clientX - this.startX));
    applyColumnWidth(this.table, this.column, this.width);
  };

  private readonly release = (): void => {
    this.stop();
    if (this.width === null || !this.wrap.isConnected) return;
    const effect = setColumnWidth.of({ table: this.view.posAtDOM(this.wrap), columns: Number(this.wrap.dataset['columns']), column: this.column, width: this.width });
    this.view.dispatch({ effects: effect });
  };

  private readonly cancel = (): void => {
    this.stop();
    applyColumnWidth(this.table, this.column, this.previous);
  };

  private stop(): void {
    this.handle.classList.remove(RESIZING);
    highlightResizeColumn(this.handle, this.handle.matches(':hover'));
    this.handle.removeEventListener('pointermove', this.move);
    this.handle.removeEventListener('pointerup', this.release);
    this.handle.removeEventListener('pointercancel', this.cancel);
    this.handle.removeEventListener('lostpointercapture', this.cancel);
  }
}

/**
 * Clicks: check boxes toggle `[ ]`/`[x]`; table "+"/"×" buttons send `tableAction`; "Edit source"
 * puts the caret at the table start; a click on a table cell opens the cell editor in it; a press on a
 * header cell of a writable table can also drag the column onto another header cell; a click
 * on a formula, a diagram or an HTML block puts the caret at its start.
 * Ctrl/Cmd-clicks are left to the page handler (link / gotoSource).
 */
function clicks(command: (c: Command) => void): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target as HTMLElement | null;
      if (!target) return false;
      // Right button on a rendered table: keep the widget (no caret move); `contextmenu` follows.
      if (event.button === 2 && target.closest('.md-table-wrap')) {
        event.preventDefault();
        return true;
      }
      if (event.button !== 0 || event.ctrlKey || event.metaKey) return false;
      const btn = target.closest<HTMLElement>(`.${TABLE_BUTTON}`);
      const wrap = target.closest<HTMLElement>('.md-table-wrap');
      if (target.classList.contains('md-task')) {
        const pos = view.posAtDOM(target);
        const text = view.state.doc.sliceString(pos, pos + 3);
        if (!/^\[[ xX]\]$/.test(text) || view.state.readOnly) return false;
        view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: text[1] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
        event.preventDefault();
        return true;
      }
      if (btn && wrap) {
        event.preventDefault();
        if (view.state.readOnly) return true;
        const from = view.posAtDOM(wrap);
        const kind = btn.dataset['kind'] as TableButtonKind;
        if (kind === 'source') {
          view.dispatch({ selection: { anchor: from } });
          view.focus();
          return true;
        }
        command(
          tableActionFor(
            { kind, index: Number(btn.dataset['index']) },
            { from, to: from + Number(wrap.dataset['length']) },
            Number(wrap.dataset['rows']),
            Number(wrap.dataset['columns']),
          ),
        );
        return true;
      }
      if (wrap) {
        event.preventDefault();
        const header = target.closest<HTMLElement>('th');
        if (header && !view.state.readOnly && !view.state.facet(awaitingDoubleClick)) {
          new HeaderDrag(view, command, wrap, header, event).start();
          return true;
        }
        selectCell(view, wrap, target);
        return true;
      }
      // A rendered formula, diagram or HTML block: the caret goes to its start (the block then shows its source).
      const heavy = target.closest('.md-math, .md-mermaid, .md-html') ?? target.closest('.md-drawio-header')?.closest('.md-drawio');
      if (heavy) {
        view.dispatch({ selection: { anchor: view.posAtDOM(heavy) } });
        view.focus();
        event.preventDefault();
        return true;
      }
      return false;
    },
  });
}

/**
 * A pointer down anywhere but in the cell editor or on a table cell closes the cell editor (a cell press moves it).
 * A pointer down anywhere but in the cell popup or its format palette discards the popup; its click opens no cell editor.
 */
function closeOnPointerDown(view: EditorView, target: EventTarget | null): void {
  const popup = view.plugin(cellPopup);
  if (popup) popup.clickConsumed = false;
  const edit = view.state.field(cellEdit, false);
  if (!edit) return;
  if (edit.popup) {
    if (!(target instanceof Element && (target.closest(`.${CELL_POPUP}`) || target.closest(`.${CELL_PALETTE}`)))) popup?.discardFromClick();
    return;
  }
  if (target instanceof Element && (target.closest(`.${CELL_EDITOR}`) || target.closest(`.${CELL_PALETTE}`) || (target.closest('.md-table-wrap [data-row]') && !target.closest(`.${TABLE_BUTTON}`)))) return;
  CellEditor.of(view)?.close();
}

/** Watches pointer downs in the whole page (margins and the scroller included) for the cell editor. */
const cellEditCloser = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      document.addEventListener('pointerdown', this.down, true);
    }
    private readonly down = (event: PointerEvent): void => closeOnPointerDown(this.view, event.target);
    destroy(): void {
      document.removeEventListener('pointerdown', this.down, true);
    }
  },
);

function hasEffect<T>(u: ViewUpdate, type: StateEffectType<T>): boolean {
  return u.transactions.some((tr) => tr.effects.some((e) => e.is(type)));
}

/** Table cells are widgets: a `paths` or `commits` answer toggles `md-path`/`md-commit` on their code in place. */
const codeLinksPlugin = ViewPlugin.fromClass(
  class {
    update(u: ViewUpdate): void {
      const paths = hasEffect(u, pathsChanged);
      const commits = hasEffect(u, commitsChanged);
      if (!paths && !commits) return;
      const docId = u.state.facet(docIdFacet);
      if (paths) {
        for (const span of u.view.dom.querySelectorAll<HTMLElement>('.md-table-wrap [data-path]')) {
          span.classList.toggle('md-path', pathExists(docId, span.dataset['path'] ?? ''));
        }
      }
      if (commits) {
        for (const span of u.view.dom.querySelectorAll<HTMLElement>('.md-table-wrap [data-commit]')) {
          span.classList.toggle('md-commit', commitExists(docId, span.dataset['commit'] ?? ''));
        }
      }
    }
  },
);

export function livePreview(command: (c: Command) => void): Extension {
  return [cellEdit, columnWidths, pageCommand.of(command), cellEditCloser, cellPopup, cellPalette, inlinePlugin, tableField, windowPlugin, codeLinksPlugin, clicks(command)];
}
