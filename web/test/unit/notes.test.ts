/* L1 notes: the line scan finds the notes and their ranges; the field follows edits and settings. */
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { type Note, mergeNoteSpans, noteRangeLineStarts, noteSettingsChanged, notesField, scanNotes, setNoteSettings, setNotes } from '../../src/notes';

// Relative prefixes: an absolute `l<n>` points to another line once a line is inserted above it.
const EXAMPLE = ['# Title', 'intro', '> rl-1 check intro', '> more', 'text', '```', '> not a note', '```', '> rl-7 see intro'].join('\n');

function stateOf(text: string): EditorState {
  return EditorState.create({ doc: text, extensions: [EditorState.lineSeparator.of('\n'), notesField] });
}

describe('notes', () => {
  it('finds one note per block, skips front matter and fences, reads range prefixes', () => {
    const lines = [
      '---',
      '> in front matter',
      '---',
      '# Title',
      'intro',
      '> rl-1 check intro',
      '> more',
      'text',
      '```',
      '> not a note',
      '```',
      '> l5 see intro',
      '',
      '> plain',
      '',
      '> l999 x',
      '',
      '> l12abc x',
      '',
      '> L3 x',
      '',
      '> l3\r',
      ' > x',
      '~~~~',
      '~~~',
      '> inside a tilde fence',
      '~~~~',
      '````',
      '```js',
      '> inside a backtick fence',
      '````',
      '```foo``` bar',
      '> after inline code',
      '',
      '> last',
    ];
    const doc = Text.of(lines);
    const start = (line: number) => doc.line(line).from;
    const expected: Note[] = [
      { from: start(6), rangeFrom: start(5), rangeTo: start(6), text: 'check intro' },
      { from: start(12), rangeFrom: start(5), rangeTo: start(12), text: 'see intro' },
      { from: start(14), rangeFrom: -1, rangeTo: -1, text: 'plain' },
      { from: start(16), rangeFrom: start(16), rangeTo: start(35), text: 'x' },
      { from: start(18), rangeFrom: -1, rangeTo: -1, text: 'l12abc x' },
      { from: start(20), rangeFrom: -1, rangeTo: -1, text: 'L3 x' },
      { from: start(22), rangeFrom: start(3), rangeTo: start(22), text: '' },
      { from: start(33), rangeFrom: -1, rangeTo: -1, text: 'after inline code' },
      { from: start(35), rangeFrom: -1, rangeTo: -1, text: 'last' },
    ];
    expect(scanNotes(doc)).toEqual(expected);
    // Without a closing `---`, line 1 is a rule, not front matter.
    expect(scanNotes(Text.of(['---', '> after a rule']))).toEqual([{ from: 4, rangeFrom: -1, rangeTo: -1, text: 'after a rule' }]);
  });

  it('maps notes through edits and rescans when a setting changes', () => {
    let state = stateOf(EXAMPLE);
    state = state.update({ effects: setNotes.of(scanNotes(state.doc)) }).state;
    expect(state.field(notesField)).toEqual([
      { from: 14, rangeFrom: 8, rangeTo: 14, text: 'check intro' },
      { from: 66, rangeFrom: 8, rangeTo: 66, text: 'see intro' },
    ]);

    state = state.update({ changes: { from: 0, insert: 'new\n' } }).state;
    expect(state.field(notesField)).toEqual([
      { from: 18, rangeFrom: 12, rangeTo: 18, text: 'check intro' },
      { from: 70, rangeFrom: 12, rangeTo: 70, text: 'see intro' },
    ]);
    const firstNote = state.field(notesField)[0];
    // Typed on the second line of the first note: its first line and range stay before the change.
    state = state.update({ changes: { from: state.doc.line(5).to, insert: 'x' } }).state;
    expect(state.field(notesField)[0]).toBe(firstNote);
    expect(state.field(notesField)).toEqual(scanNotes(state.doc));

    try {
      setNoteSettings(false, false);
      state = state.update({ effects: noteSettingsChanged.of(null) }).state;
      expect(state.field(notesField)).toEqual([]);
    } finally {
      setNoteSettings(true, true);
    }
    state = state.update({ effects: noteSettingsChanged.of(null) }).state;
    expect(state.field(notesField)).toEqual(scanNotes(state.doc));
    expect(state.field(notesField)).toHaveLength(2);
  });

  it('colours each visible line of overlapping ranges once, nothing for a note without prefix', () => {
    const lines = ['# Plan', '', '> rl+2 check these lines', 'alpha', 'beta', 'gamma', '', '> l1 about the title', '> second line', '', '> plain'];
    while (lines.length < 39) lines.push('text');
    lines.push('> l2 far');
    const doc = Text.of(lines);
    const visible = [{ from: doc.line(3).from, to: doc.line(6).to }];
    const starts = noteRangeLineStarts(doc, mergeNoteSpans(scanNotes(doc)), visible);
    expect(starts).toEqual([doc.line(3).from, doc.line(4).from, doc.line(5).from, doc.line(6).from]);
    const plain = { from: doc.line(11).from, to: doc.line(11).to };
    expect(noteRangeLineStarts(doc, mergeNoteSpans(scanNotes(Text.of(lines.slice(0, 11)))), [plain])).toEqual([]);
  });
});
