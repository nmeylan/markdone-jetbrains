// L1: tag balance of raw HTML blocks (src/html-tags.ts), checked before the sanitizer.
import { describe, expect, it } from 'vitest';

import { unclosedTags } from '../../src/html-tags';

describe('unclosedTags', () => {
  it('accepts closed tags and tags with an optional end tag', () => {
    expect(unclosedTags('<div align="center"><b>x</b></div>')).toEqual([]);
    expect(unclosedTags('<p>one\n<p>two\n<ul><li>a<li>b</ul>\n<dl><dt>t<dd>d</dl>')).toEqual([]);
    expect(unclosedTags('<table><thead><tr><th>h<tbody><tr><td>c<tfoot><tr><td>f</table>')).toEqual([]);
  });

  it('ignores void tags', () => {
    expect(unclosedTags('<img src="a.png"><br><hr/><source srcset="b.png"><wbr>')).toEqual([]);
  });

  it('reports unclosed div and details', () => {
    expect(unclosedTags('<div>\ntext')).toEqual(['div']);
    expect(unclosedTags('<details><summary>s</summary>\nbody')).toEqual(['details']);
    expect(unclosedTags('<div><div>x</div>')).toEqual(['div']);
  });

  it('ignores a closing tag without an open tag', () => {
    expect(unclosedTags('</div>')).toEqual([]);
    expect(unclosedTags('x</span><span>y</span>')).toEqual([]);
    expect(unclosedTags('</div><div>')).toEqual(['div']);
  });

  it('is case-insensitive', () => {
    expect(unclosedTags('<DIV><Details>x</details></div>')).toEqual([]);
    expect(unclosedTags('<SPAN>x')).toEqual(['span']);
  });

  it('ignores comments', () => {
    expect(unclosedTags('<!-- <div> -->\n<b>x</b>')).toEqual([]);
    expect(unclosedTags('<b>x</b><!-- <div>')).toEqual([]);
    expect(unclosedTags('<!-- </div> --><div>')).toEqual(['div']);
  });
});
