// L1: a typed Markdown delimiter wraps each non-empty range and is inserted at each caret.
import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { deadKeyWrap, wrapSelection } from '../../src/wrap-selection';

describe('wrapSelection', () => {
  it('wraps a backward selection, keeps its direction and inserts at a caret', () => {
    const state = EditorState.create({
      doc: 'x word',
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.range(6, 2)]),
      extensions: [EditorState.allowMultipleSelections.of(true)],
    });
    const next = state.update(wrapSelection(state, '_')).state;
    expect(next.doc.toString()).toBe('_x _word_');
    expect(next.selection.ranges.map((range) => [range.anchor, range.head])).toEqual([[1, 1], [8, 4]]);
  });
});

describe('deadKeyWrap', () => {
  it('wraps the range a dead-key composition replaced by a wrap char; any other char gives null', () => {
    const remembered = EditorState.create({ doc: 'a word b', selection: EditorSelection.single(2, 6) });
    const composed = remembered.update({ changes: { from: 2, to: 6, insert: '~' } });
    const spec = deadKeyWrap(remembered, composed.changes, composed.state);
    expect(spec).not.toBeNull();
    const next = composed.state.update(spec ?? {}).state;
    expect(next.doc.toString()).toBe('a ~word~ b');
    expect(next.selection.ranges.map((range) => [range.anchor, range.head])).toEqual([[3, 7]]);
    const other = remembered.update({ changes: { from: 2, to: 6, insert: 'ñ' } });
    expect(deadKeyWrap(remembered, other.changes, other.state)).toBeNull();
  });
});
