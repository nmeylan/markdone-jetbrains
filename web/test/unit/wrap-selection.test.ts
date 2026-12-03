// L1: a typed Markdown delimiter wraps each non-empty range and is inserted at each caret.
import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { wrapSelection } from '../../src/wrap-selection';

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
