/*
 * Markdown formats of a selection, as pure text edits: the main editor and the table cell editor both use them.
 * `text` holds the selected range and enough text on each side to see a delimiter around it.
 */

export interface TextChange { from: number; to: number; insert: string }

/** Changes are at positions of the input text; `anchor` and `head` are positions after the changes. */
export interface FormatEdit { changes: TextChange[]; anchor: number; head: number }

export type InlineFormat = 'bold' | 'italic' | 'strikethrough' | 'code';

/** The delimiter runs found around (or at the ends of) a range; `outside` is false when they are inside it. */
interface DelimiterRuns { character: string; left: number; right: number; outside: boolean }

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

function delimiterCharacters(format: InlineFormat): string {
  if (format === 'bold' || format === 'italic') return '*_';
  if (format === 'strikethrough') return '~';
  return '`';
}

function insertedDelimiter(format: InlineFormat): string {
  if (format === 'bold') return '**';
  if (format === 'italic') return '*';
  if (format === 'strikethrough') return '~~';
  return '`';
}

function runBefore(text: string, pos: number, character: string, limit: number): number {
  let length = 0;
  while (pos - length > limit && text[pos - length - 1] === character) length++;
  return length;
}

function runAfter(text: string, pos: number, character: string, limit: number): number {
  let length = 0;
  while (pos + length < limit && text[pos + length] === character) length++;
  return length;
}

/** True when the char at `pos` does not exist or is not a letter or a digit. */
function isBoundary(text: string, pos: number): boolean {
  return pos < 0 || pos >= text.length || !WORD_CHARACTER.test(text[pos] ?? '');
}

/** The runs of `character` just outside `from..to`, else just inside it; null when neither side pair is found. */
function runsOf(text: string, from: number, to: number, character: string): DelimiterRuns | null {
  const outsideLeft = runBefore(text, from, character, 0);
  const outsideRight = runAfter(text, to, character, text.length);
  if (outsideLeft > 0 && outsideRight > 0) {
    // `_` is a delimiter only at a word boundary.
    if (character === '_' && (!isBoundary(text, from - outsideLeft - 1) || !isBoundary(text, to + outsideRight))) return null;
    return { character, left: outsideLeft, right: outsideRight, outside: true };
  }
  const insideLeft = runAfter(text, from, character, to);
  const insideRight = runBefore(text, to, character, from);
  if (insideLeft === 0 || insideRight === 0 || 2 * insideLeft > to - from || 2 * insideRight > to - from) return null;
  if (character === '_' && (!isBoundary(text, from - 1) || !isBoundary(text, to))) return null;
  return { character, left: insideLeft, right: insideRight, outside: false };
}

function isPresent(runs: DelimiterRuns, format: InlineFormat): boolean {
  if (runs.left !== runs.right) return false;
  if (format === 'bold') return runs.left === 2 || runs.left === 3;
  if (format === 'italic') return runs.left === 1 || runs.left === 3;
  if (format === 'strikethrough') return runs.left === 2;
  return true;
}

/** The delimiter length a removal takes from each side. */
function removedLength(runs: DelimiterRuns, format: InlineFormat): number {
  if (format === 'code') return runs.left;
  return format === 'italic' ? 1 : 2;
}

/** The runs of the first delimiter character that makes `format` present around `from..to`, or null. */
function presentRuns(text: string, from: number, to: number, format: InlineFormat): DelimiterRuns | null {
  const characters = delimiterCharacters(format);
  for (const character of characters) {
    const runs = runsOf(text, from, to, character);
    if (runs !== null && isPresent(runs, format)) return runs;
  }
  return null;
}

function selectedEdit(changes: TextChange[], from: number, to: number, backward: boolean): FormatEdit {
  return backward ? { changes, anchor: to, head: from } : { changes, anchor: from, head: to };
}

/** Removes `format` when it is directly around the range or at its ends, else wraps the range; the inner text stays selected. */
export function toggleInline(text: string, anchor: number, head: number, format: InlineFormat): FormatEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const backward = anchor > head;
  const runs = presentRuns(text, from, to, format);
  if (runs === null) {
    const delimiter = insertedDelimiter(format);
    const changes = [{ from, to: from, insert: delimiter }, { from: to, to, insert: delimiter }];
    return selectedEdit(changes, from + delimiter.length, to + delimiter.length, backward);
  }
  const length = removedLength(runs, format);
  if (runs.outside) {
    const changes = [{ from: from - length, to: from, insert: '' }, { from: to, to: to + length, insert: '' }];
    return selectedEdit(changes, from - length, to - length, backward);
  }
  const changes = [{ from, to: from + length, insert: '' }, { from: to - length, to, insert: '' }];
  return selectedEdit(changes, from, to - 2 * length, backward);
}

/** Wraps the range as the text of a Markdown link with an empty destination; the caret goes inside `()`. */
export function insertLink(text: string, anchor: number, head: number): FormatEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const changes = [{ from, to: from, insert: '[' }, { from: to, to, insert: ']()' }];
  const caret = to + 3;
  return { changes, anchor: caret, head: caret };
}

const COLOR_SPAN_OPEN = /<span style="color: ?([^";<>]*)">$/;
const COLOR_SPAN_CLOSE = '</span>';
const COLOR_SPAN = /^<span style="color: ?([^";<>]*)">(?:(?!<\/?span)[\s\S])*<\/span>$/;
const COLOR_PROPERTY = 'style="color:';

/** The change that replaces the color value, of length `length`, of a `<span style="color:…">` tag at `tagStart`. */
function colorValueChange(text: string, tagStart: number, length: number, color: string): TextChange {
  let start = text.indexOf(COLOR_PROPERTY, tagStart) + COLOR_PROPERTY.length;
  if (text[start] === ' ') start++;
  return { from: start, to: start + length, insert: color };
}

/**
 * Replaces the color of a `<span style="color:…">` directly around the range or selected as a whole, else wraps the
 * range in such a span; the selection keeps its text and direction.
 */
export function setColor(text: string, anchor: number, head: number, color: string): FormatEdit {
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const backward = anchor > head;
  const around = COLOR_SPAN_OPEN.exec(text.slice(0, from));
  if (around !== null && text.startsWith(COLOR_SPAN_CLOSE, to)) {
    const change = colorValueChange(text, around.index, around[1]?.length ?? 0, color);
    const shift = color.length - (change.to - change.from);
    return selectedEdit([change], from + shift, to + shift, backward);
  }
  const whole = COLOR_SPAN.exec(text.slice(from, to));
  if (whole !== null) {
    const change = colorValueChange(text, from, whole[1]?.length ?? 0, color);
    return selectedEdit([change], from, to + color.length - (change.to - change.from), backward);
  }
  const open = `<span style="color:${color}">`;
  const changes = [{ from, to: from, insert: open }, { from: to, to, insert: COLOR_SPAN_CLOSE }];
  return selectedEdit(changes, from + open.length, to + open.length, backward);
}
