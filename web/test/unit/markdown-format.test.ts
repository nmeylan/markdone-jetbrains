// L1: an inline format toggles on the selection; the inner text stays selected with the same direction. A link wraps it.
// A color wraps the selection in a span or replaces the color of the span around it.
import { describe, expect, it } from 'vitest';

import { type FormatEdit, type InlineFormat, insertLink, setColor, toggleInline } from '../../src/markdown-format';

/** Text with `|` around the selection (a selection from left to right). */
interface Case { input: string; format: InlineFormat; output: string }

const CASES: Case[] = [
  { input: 'a |w| b', format: 'bold', output: 'a **|w|** b' },
  { input: 'a **|w|** b', format: 'bold', output: 'a |w| b' },
  { input: 'a |**w**| b', format: 'bold', output: 'a |w| b' },
  { input: 'a **|w|** b', format: 'italic', output: 'a ***|w|*** b' },
  { input: 'a ***|w|*** b', format: 'bold', output: 'a *|w|* b' },
  { input: 'a *|w|* b', format: 'bold', output: 'a ***|w|*** b' },
  { input: 'a __|w|__ b', format: 'bold', output: 'a |w| b' },
  { input: 'a_|b|_c', format: 'italic', output: 'a_*|b|*_c' },
  { input: 'a **|w|* b', format: 'bold', output: 'a ****|w|*** b' },
  { input: 'a ~~|w|~~ b', format: 'strikethrough', output: 'a |w| b' },
  { input: 'a `|w|` b', format: 'code', output: 'a |w| b' },
  { input: 'a ``|w|`` b', format: 'code', output: 'a |w| b' },
];

function applyEdit(text: string, edit: FormatEdit): string {
  let result = text;
  for (const change of [...edit.changes].reverse()) {
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

function marked(text: string, from: number, to: number): string {
  return `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

describe('toggleInline', () => {
  it('removes a present format and wraps an absent one, for each selection direction', () => {
    for (const { input, format, output } of CASES) {
      const from = input.indexOf('|');
      const to = input.indexOf('|', from + 1) - 1;
      const text = input.replaceAll('|', '');
      const forward = toggleInline(text, from, to, format);
      expect(marked(applyEdit(text, forward), forward.anchor, forward.head), `${input} ${format}`).toBe(output);
      const backward = toggleInline(text, to, from, format);
      expect([backward.anchor, backward.head]).toEqual([forward.head, forward.anchor]);
    }
  });
});

describe('insertLink', () => {
  it('wraps the selection as link text and puts the caret inside the empty destination', () => {
    const edit = insertLink('see word', 4, 8);
    expect(applyEdit('see word', edit)).toBe('see [word]()');
    expect([edit.anchor, edit.head]).toEqual([11, 11]);
  });
});

describe('setColor', () => {
  it('wraps the selection in a color span, or replaces the color of the span around it or selected', () => {
    const cases = [
      { input: 'a |w| b', output: 'a <span style="color:#00ff00">|w|</span> b' },
      { input: 'a <span style="color:#ff0000">|w|</span> b', output: 'a <span style="color:#00ff00">|w|</span> b' },
      { input: 'a <span style="color: red">|w|</span> b', output: 'a <span style="color: #00ff00">|w|</span> b' },
      { input: 'a |<span style="color:#ff0000">w</span>| b', output: 'a |<span style="color:#00ff00">w</span>| b' },
      {
        input: '|<span style="color:red">a</span> b <span style="color:blue">c</span>|',
        output: '<span style="color:#00ff00">|<span style="color:red">a</span> b <span style="color:blue">c</span>|</span>',
      },
    ];
    for (const { input, output } of cases) {
      const from = input.indexOf('|');
      const to = input.indexOf('|', from + 1) - 1;
      const text = input.replaceAll('|', '');
      const edit = setColor(text, to, from, '#00ff00');
      expect(marked(applyEdit(text, edit), edit.head, edit.anchor), input).toBe(output);
      expect(edit.anchor).toBeGreaterThan(edit.head);
    }
  });
});
