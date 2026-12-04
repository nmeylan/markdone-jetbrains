/*
 * Notes: blocks of `>` lines at column 0, outside fenced code and front matter. The first line may
 * start with a range prefix (`l<n>`, `rl-<n>`, `rl+<n>`) that covers lines from the note to a target.
 * Found by a full line scan (the syntax tree is partial on large documents), at state creation, when
 * a setting turns on, and 150 ms after the last edit; in between, the stored notes are mapped.
 */
import { type ChangeDesc, type Extension, RangeSetBuilder, StateEffect, StateField, type Text, type Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

export interface Note {
  /** Start of the note first line. */
  from: number;
  /** Start of the first covered line; -1 without range prefix. */
  rangeFrom: number;
  /** Start of the last covered line; -1 without range prefix. */
  rangeTo: number;
  /** First line text after `>`, the optional space, the prefix and its space. */
  text: string;
}

const NO_RANGE = -1;
const SCAN_DELAY_MS = 150;

const GREATER_THAN = 62;
const SPACE = 32;
const CARRIAGE_RETURN = 13;
const BACKTICK = 96;
const TILDE = 126;
const LOWER_L = 108;
const LOWER_R = 114;
const PLUS = 43;
const MINUS = 45;
const DIGIT_ZERO = 48;
const DIGIT_NINE = 57;

let notesListOn = true;
let noteRangesOn = true;

/** Counters for tests and perf reports. */
export const noteStats = { scans: 0, lastScanMs: 0, maxScanMs: 0 };

export const setNotes = StateEffect.define<readonly Note[]>();
/** A debounced scan ran; the panel syncs its line labels on it even when the notes did not change. */
export const notesScanned = StateEffect.define<null>();
export const noteSettingsChanged = StateEffect.define<null>();

/** Returns true when a value changed. */
export function setNoteSettings(notesList: boolean, noteRanges: boolean): boolean {
  if (notesList === notesListOn && noteRanges === noteRangesOn) return false;
  notesListOn = notesList;
  noteRangesOn = noteRanges;
  return true;
}

export function notesListEnabled(): boolean {
  return notesListOn;
}

export function noteRangesEnabled(): boolean {
  return noteRangesOn;
}

function notesActive(): boolean {
  return notesListOn || noteRangesOn;
}

/** Fence opened by a line: its character and length. */
interface Fence {
  character: number;
  length: number;
}

/** Range prefix of a note first line: column of the note text and target line (not clamped). */
interface RangePrefix {
  end: number;
  targetLine: number;
}

function skipIndent(line: string): number {
  let index = 0;
  while (index < 3 && line.charCodeAt(index) === SPACE) index++;
  return index;
}

function runLength(line: string, from: number, character: number): number {
  let index = from;
  while (line.charCodeAt(index) === character) index++;
  return index - from;
}

/** True when the line holds only spaces or `\r` from `from` on. */
function onlySpacesFrom(line: string, from: number): boolean {
  for (let index = from; index < line.length; index++) {
    const code = line.charCodeAt(index);
    if (code !== SPACE && code !== CARRIAGE_RETURN) return false;
  }
  return true;
}

function fenceOpenedBy(line: string): Fence | null {
  const start = skipIndent(line);
  const character = line.charCodeAt(start);
  if (character !== BACKTICK && character !== TILDE) return null;
  const length = runLength(line, start, character);
  if (length < 3) return null;
  // CommonMark: a backtick in the info string means inline code, not a fence.
  if (character === BACKTICK && line.indexOf('`', start + length) >= 0) return null;
  return { character, length };
}

function closesFence(line: string, fence: Fence): boolean {
  const start = skipIndent(line);
  const length = runLength(line, start, fence.character);
  return length >= fence.length && onlySpacesFrom(line, start + length);
}

function isFrontMatterFence(line: string): boolean {
  return line.startsWith('---') && onlySpacesFrom(line, 3);
}

/** Line number of the closing `---` of the front matter; 0 when the document has none (line 1 is then a rule). */
function frontMatterEndLine(doc: Text): number {
  if (!isFrontMatterFence(doc.line(1).text)) return 0;
  let lineNumber = 1;
  for (const line of doc.iterLines(2)) {
    lineNumber++;
    if (isFrontMatterFence(line)) return lineNumber;
  }
  return 0;
}

/** Column after `>` and one optional space. */
function quoteTextStart(line: string): number {
  return line.charCodeAt(1) === SPACE ? 2 : 1;
}

function readPrefix(line: string, anchorLine: number): RangePrefix | null {
  const start = quoteTextStart(line);
  let index = start;
  let direction = 0;
  if (line.charCodeAt(index) === LOWER_R) {
    index++;
    if (line.charCodeAt(index) !== LOWER_L) return null;
    const sign = line.charCodeAt(index + 1);
    if (sign === PLUS) direction = 1;
    else if (sign === MINUS) direction = -1;
    else return null;
    index += 2;
  } else if (line.charCodeAt(index) === LOWER_L) {
    index++;
  } else {
    return null;
  }
  const digitsStart = index;
  let amount = 0;
  for (let code = line.charCodeAt(index); code >= DIGIT_ZERO && code <= DIGIT_NINE; code = line.charCodeAt(++index)) {
    amount = amount * 10 + (code - DIGIT_ZERO);
  }
  if (index === digitsStart) return null;
  let end: number;
  if (index === line.length || line.charCodeAt(index) === CARRIAGE_RETURN) end = index;
  else if (line.charCodeAt(index) === SPACE) end = index + 1;
  else return null;
  return { end, targetLine: direction === 0 ? amount : anchorLine + direction * amount };
}

/** Column of the note text after `>`, one space, the range prefix and its space; 0 when no prefix. */
export function notePrefixEnd(line: string): number {
  return readPrefix(line, 1)?.end ?? 0;
}

export function scanNotes(doc: Text): Note[] {
  const startMs = performance.now();
  const notes: Note[] = [];
  let pos = 0;
  let lineNumber = 0;
  let inNote = false;
  const frontMatterEnd = frontMatterEndLine(doc);
  let fence: Fence | null = null;
  for (const line of doc.iterLines()) {
    lineNumber++;
    if (lineNumber <= frontMatterEnd) {
      // Front matter: no note.
    } else if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
    } else if (line.charCodeAt(0) === GREATER_THAN) {
      if (!inNote) notes.push(noteAt(doc, line, pos, lineNumber));
      inNote = true;
    } else {
      inNote = false;
      fence = fenceOpenedBy(line);
    }
    pos += line.length + 1;
  }
  recordScan(performance.now() - startMs);
  return notes;
}

function recordScan(durationMs: number): void {
  noteStats.scans++;
  noteStats.lastScanMs = durationMs;
  noteStats.maxScanMs = Math.max(noteStats.maxScanMs, durationMs);
}

function noteAt(doc: Text, line: string, from: number, lineNumber: number): Note {
  const textEnd = line.charCodeAt(line.length - 1) === CARRIAGE_RETURN ? line.length - 1 : line.length;
  const prefix = readPrefix(line, lineNumber);
  if (prefix === null) return { from, rangeFrom: NO_RANGE, rangeTo: NO_RANGE, text: line.slice(quoteTextStart(line), textEnd) };
  const target = Math.max(1, Math.min(doc.lines, prefix.targetLine));
  const rangeFrom = target < lineNumber ? doc.line(target).from : from;
  const rangeTo = target > lineNumber ? doc.line(target).from : from;
  return { from, rangeFrom, rangeTo, text: line.slice(prefix.end, Math.max(prefix.end, textEnd)) };
}

function firstChangedPos(changes: ChangeDesc): number {
  let first = -1;
  changes.iterChangedRanges((fromA) => {
    if (first < 0) first = fromA;
  });
  return first;
}

function mapRangePos(pos: number, changes: ChangeDesc): number {
  return pos === NO_RANGE ? NO_RANGE : changes.mapPos(pos, -1);
}

/** Line starts stay line starts when text is typed at them (`mapPos(pos, -1)`); notes before the change are reused. */
function mapNotes(notes: readonly Note[], changes: ChangeDesc): readonly Note[] {
  const first = firstChangedPos(changes);
  const mapped: Note[] = [];
  for (const note of notes) {
    if (note.from < first && note.rangeFrom < first && note.rangeTo < first) {
      mapped.push(note);
    } else {
      mapped.push({
        from: changes.mapPos(note.from, -1),
        rangeFrom: mapRangePos(note.rangeFrom, changes),
        rangeTo: mapRangePos(note.rangeTo, changes),
        text: note.text,
      });
    }
  }
  return mapped;
}

function sameNotes(left: readonly Note[], right: readonly Note[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const a = left[index] as Note;
    const b = right[index] as Note;
    if (a.from !== b.from || a.rangeFrom !== b.rangeFrom || a.rangeTo !== b.rangeTo || a.text !== b.text) return false;
  }
  return true;
}

export const notesField = StateField.define<readonly Note[]>({
  create: (state) => (notesActive() ? scanNotes(state.doc) : []),
  update(notes, transaction) {
    return nextNotes(notes, transaction);
  },
});

/** setNotes value; on noteSettingsChanged a scan at once (or [] when both settings are off); else mapped notes. */
function nextNotes(notes: readonly Note[], transaction: Transaction): readonly Note[] {
  for (const effect of transaction.effects) {
    if (effect.is(setNotes)) return effect.value;
    if (effect.is(noteSettingsChanged)) return notesActive() ? scanNotes(transaction.state.doc) : [];
  }
  return transaction.docChanged ? mapNotes(notes, transaction.changes) : notes;
}

class NoteScanner {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly view: EditorView) {}

  update(update: ViewUpdate): void {
    if (update.docChanged) this.restart();
  }

  destroy(): void {
    this.stop();
  }

  private restart(): void {
    this.stop();
    if (notesActive()) this.timer = setTimeout(() => this.scan(), SCAN_DELAY_MS);
  }

  private scan(): void {
    this.timer = null;
    if (!notesActive()) return;
    const notes = scanNotes(this.view.state.doc);
    if (sameNotes(notes, this.view.state.field(notesField))) this.view.dispatch({ effects: notesScanned.of(null) });
    else this.view.dispatch({ effects: [notesScanned.of(null), setNotes.of(notes)] });
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Covered lines of one or more overlapping note ranges: offsets of the first and last line starts. */
interface LineSpan {
  from: number;
  to: number;
}

/** Index of the note that starts at `lineFrom`, or -1. */
export function noteStartingAt(notes: readonly Note[], lineFrom: number): number {
  let low = 0;
  let high = notes.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const from = (notes[middle] as Note).from;
    if (from === lineFrom) return middle;
    if (from < lineFrom) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

function compareSpans(left: LineSpan, right: LineSpan): number {
  return left.from - right.from;
}

/** Sorted, disjoint spans of the ranges of the notes with a prefix (a later `> l1` note covers from line 1). */
export function mergeNoteSpans(notes: readonly Note[]): LineSpan[] {
  const ranges: LineSpan[] = [];
  for (const note of notes) {
    if (note.rangeFrom !== NO_RANGE) ranges.push({ from: note.rangeFrom, to: note.rangeTo });
  }
  ranges.sort(compareSpans);
  const merged: LineSpan[] = [];
  let last: LineSpan | null = null;
  for (const range of ranges) {
    if (last !== null && range.from <= last.to) {
      last.to = Math.max(last.to, range.to);
    } else {
      last = range;
      merged.push(range);
    }
  }
  return merged;
}

/** Spans may touch after a deletion; the line starts are deduplicated when read. */
function mapSpans(spans: readonly LineSpan[], changes: ChangeDesc): LineSpan[] {
  const mapped: LineSpan[] = [];
  for (const span of spans) mapped.push({ from: changes.mapPos(span.from, -1), to: changes.mapPos(span.to, -1) });
  return mapped;
}

/** Index of the first span that ends at or after `pos`. */
function firstSpanEndingFrom(spans: readonly LineSpan[], pos: number): number {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((spans[middle] as LineSpan).to < pos) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Starts of the visible lines covered by a span, sorted, each once. */
export function noteRangeLineStarts(doc: Text, spans: readonly LineSpan[], visible: readonly { from: number; to: number }[]): number[] {
  const starts: number[] = [];
  let lastStart = -1;
  for (const range of visible) {
    const visibleStart = doc.lineAt(range.from).from;
    for (let index = firstSpanEndingFrom(spans, visibleStart); index < spans.length; index++) {
      const span = spans[index] as LineSpan;
      if (span.from > range.to) break;
      let line = doc.lineAt(Math.max(span.from, visibleStart));
      while (line.from <= span.to && line.from <= range.to) {
        if (line.from > lastStart) {
          starts.push(line.from);
          lastStart = line.from;
        }
        if (line.to >= doc.length) break;
        line = doc.lineAt(line.to + 1);
      }
    }
  }
  return starts;
}

function replacesNotes(update: ViewUpdate): boolean {
  for (const transaction of update.transactions) {
    for (const effect of transaction.effects) {
      if (effect.is(setNotes) || effect.is(noteSettingsChanged)) return true;
    }
  }
  return false;
}

/** True when the notes were replaced, scanned or a note setting changed: the panel syncs on these only. */
export function notesUpdated(update: ViewUpdate): boolean {
  for (const transaction of update.transactions) {
    for (const effect of transaction.effects) {
      if (effect.is(setNotes) || effect.is(notesScanned) || effect.is(noteSettingsChanged)) return true;
    }
  }
  return false;
}

const noteRangeLine = Decoration.line({ class: 'md-note-range' });

/** Spans are merged only when the notes are replaced; between scans they are mapped through the edits. */
class NoteRangeBackground {
  decorations: DecorationSet = Decoration.none;
  private spans: LineSpan[];

  constructor(view: EditorView) {
    this.spans = mergeNoteSpans(view.state.field(notesField));
    this.build(view);
  }

  update(update: ViewUpdate): void {
    if (replacesNotes(update)) this.spans = mergeNoteSpans(update.state.field(notesField));
    else if (update.docChanged) this.spans = mapSpans(this.spans, update.changes);
    else if (!update.viewportChanged) return;
    this.build(update.view);
  }

  private build(view: EditorView): void {
    if (!noteRangesOn) {
      this.decorations = Decoration.none;
      return;
    }
    const builder = new RangeSetBuilder<Decoration>();
    for (const start of noteRangeLineStarts(view.state.doc, this.spans, view.visibleRanges)) builder.add(start, start, noteRangeLine);
    this.decorations = builder.finish();
  }
}

export const notes: Extension = [
  notesField,
  ViewPlugin.fromClass(NoteScanner),
  ViewPlugin.fromClass(NoteRangeBackground, { decorations: (plugin) => plugin.decorations }),
];
