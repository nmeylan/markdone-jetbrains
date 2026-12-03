// L1: tag balance of raw HTML blocks (src/html-tags.ts), checked before the sanitizer; inline HTML patterns.
import { describe, expect, it } from 'vitest';

import { inlineHtmlOf, inlineHtmlPairs, unclosedTags } from '../../src/html-tags';
import { markdownParser } from '../../src/language';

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

describe('inlineHtmlPairs', () => {
  /** Tags of `src` in order, as the parser gives them (one block). */
  const tagsOf = (src: string) => Array.from(src.matchAll(/<[^>]*>/g), (m) => ({ from: m.index, to: m.index + m[0].length, text: m[0] }));
  const kinds = (src: string) => inlineHtmlPairs(tagsOf(src)).map((h) => [h.kind, src.slice(h.open.from, 'close' in h ? h.close.to : h.open.to)]);

  it('matches format pairs, links, anchors, <br> and <img>', () => {
    expect(inlineHtmlPairs(tagsOf('a <kbd>Ctrl</kbd> b'))).toEqual([{ kind: 'mark', open: { from: 2, to: 7 }, close: { from: 11, to: 17 }, cls: 'md-html-kbd' }]);
    expect(inlineHtmlPairs(tagsOf('<a href="https://x.y">x</a>'))).toEqual([{ kind: 'link', open: { from: 0, to: 22 }, close: { from: 23, to: 27 }, href: 'https://x.y' }]);
    expect(kinds('<SUP>2</sup> <a id="top"></a> <a name=\'n.1\'></a> x<br>y<br/>z<br /> <img src="a.png" alt="a" width="10" height="20">')).toEqual([
      ['mark', '<SUP>2</sup>'],
      ['anchor', '<a id="top"></a>'],
      ['anchor', "<a name='n.1'></a>"],
      ['br', '<br>'],
      ['br', '<br/>'],
      ['br', '<br />'],
      ['img', '<img src="a.png" alt="a" width="10" height="20">'],
    ]);
    expect(inlineHtmlPairs(tagsOf('<img src="a.png" alt="logo">'))).toMatchObject([{ kind: 'img', src: 'a.png', alt: 'logo' }]);
  });

  it('decodes entities in href, src and alt', () => {
    expect(inlineHtmlPairs(tagsOf('<a href="https://x.y/?a=1&amp;b=2&#x26;c=&#51;">x</a>'))).toMatchObject([{ kind: 'link', href: 'https://x.y/?a=1&b=2&c=3' }]);
    expect(inlineHtmlPairs(tagsOf('<img src="a&amp;b.png" alt="&lt;&quot;x&quot;&gt; &#39;y&apos; &nbsp;">'))).toMatchObject([
      { kind: 'img', src: 'a&b.png', alt: '<"x"> \'y\' &nbsp;' },
    ]);
  });

  it('rejects nesting: only the innermost pair matches', () => {
    expect(kinds('<b><i>x</i></b>')).toEqual([['mark', '<i>x</i>']]);
    expect(kinds('<kbd>a<br>b</kbd>')).toEqual([['br', '<br>']]);
  });

  it('rejects extra attributes, other tags and mismatched names', () => {
    expect(kinds('<kbd onclick="f()">x</kbd> <b style="color:red">y</b> <span>z</span> <b>q</i>')).toEqual([]);
    expect(kinds('<a href="x" onclick="f()">x</a> <a id="x" name="y"></a> <a id="a b"></a> <a id="x">text</a>')).toEqual([]);
    expect(kinds('<img src="a.png" onerror="f()"> <img alt="no src"> <img src=x> <br class="x"> <i/>')).toEqual([]);
    expect(kinds('</b>x<b>')).toEqual([]);
  });

  it('matches <span style> and <font color> with colors only, the style rebuilt', () => {
    expect(inlineHtmlPairs(tagsOf('<span style="Color:#c00 ; background-color: rgb(255, 240, 0);">x</span>'))).toMatchObject([
      { kind: 'mark', cls: 'md-html-span', style: 'color: #c00; background-color: rgb(255, 240, 0)' },
    ]);
    expect(inlineHtmlPairs(tagsOf("<font color='green'>x</font>"))).toMatchObject([{ kind: 'mark', cls: 'md-html-font', style: 'color: green' }]);
    expect(
      kinds(
        '<span style="background: url(https://evil.example/x.png)">a</span> <span style="color: red; font-size: 9px">b</span> <span style="color: url(x)">c</span> <span style="">d</span> <span style="color: red" title="t">e</span> <font color="red" size="7">f</font> <font color="#zzz">g</font>',
      ),
    ).toEqual([]);
  });

  it('does not pair tags of two blocks', () => {
    const text = 'a <kbd>x\n\ny</kbd> b\n\n# H <sub>1\n\n<sub>2</sub>\n';
    const blocks: string[][] = [];
    markdownParser.parse(text).iterate({
      enter: (ref) => {
        if (ref.name !== 'Paragraph' && !ref.name.startsWith('ATXHeading')) return;
        blocks.push(inlineHtmlOf(ref.node, (a, b) => text.slice(a, b)).map((h) => text.slice(h.open.from, 'close' in h ? h.close.to : h.open.to)));
        return false;
      },
    });
    expect(blocks).toEqual([[], [], [], ['<sub>2</sub>']]);
  });
});
