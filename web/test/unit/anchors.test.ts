// L1: target of a `#id` link (src/anchors.ts).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { describe, expect, it } from 'vitest';

import { findAnchor as findInDoc } from '../../src/anchors';
import { decodeEntities } from '../../src/html-tags';
import { markdownParser } from '../../src/language';

const findAnchor = (text: string, id: string) => findInDoc(Text.of(text.split('\n')), id);

describe('findAnchor', () => {
  it('finds <a id> and <a name> before a heading with the same slug', () => {
    const text = '# Top\n\ntext <a id="top"></a> and <a class="x" name=\'n.1\'></a>\n';
    expect(findAnchor(text, 'top')).toBe(text.indexOf('<a id'));
    expect(findAnchor(text, 'n.1')).toBe(text.indexOf('<a class'));
  });

  it('ignores <a id> inside fenced code', () => {
    const text = '```html\n<a id="x"></a>\n```\n\n# X\n\nlater <a id="x"></a>\n';
    expect(findAnchor(text, 'x')).toBe(text.lastIndexOf('<a id'));
    expect(findAnchor('```\n<a id="y"></a>\n```\n', 'y')).toBeNull();
    expect(findAnchor('~~~~\n<a id="y"></a>\n~~~\n<a id="y"></a>\n~~~~\n', 'y')).toBeNull();
  });

  it('matches the id case-sensitively, the tag and attribute names in any case, not data-id', () => {
    const text = '<a id="Top"></a> <A ID="top"></A>\n';
    expect(findAnchor(text, 'top')).toBe(text.indexOf('<A'));
    expect(findAnchor('<a data-id="x" data-name="x"></a>\n', 'x')).toBeNull();
    expect(findAnchor('# X\n\n<a data-id="x"></a>\n', 'x')).toBe(0);
  });

  it('finds a heading by its GitHub slug', () => {
    const text = 'intro\n\n## Hello, *World*! `code` [link](https://x.y) ##\n\nSetext Title\n---\n';
    expect(findAnchor(text, 'hello-world-code-link')).toBe(text.indexOf('##'));
    expect(findAnchor(text, 'setext-title')).toBe(text.indexOf('Setext'));
    expect(findAnchor('# snake_case and-dash\n', 'snake_case-and-dash')).toBe(0);
  });

  it('keeps autolink URLs and decodes entities in the heading text', () => {
    expect(findAnchor('## See https://a.b\n', 'see-httpsab')).toBe(0);
    expect(findAnchor('# A &amp; B\n', 'a--b')).toBe(0);
  });

  it('keeps Unicode letters; decodes a percent-encoded fragment', () => {
    expect(findAnchor('# Café Über 日本語\n', 'café-über-日本語')).toBe(0);
    expect(findAnchor('x\n\n# Café\n', 'caf%C3%A9')).toBe(3);
    expect(findAnchor('<a id="50%"></a>\n', '50%')).toBe(0);
  });

  it('adds -1, -2 to duplicate slugs', () => {
    const text = '# A\n\n# A\n\n# A\n';
    expect(findAnchor(text, 'a')).toBe(0);
    expect(findAnchor(text, 'a-1')).toBe(5);
    expect(findAnchor(text, 'a-2')).toBe(10);
    expect(findAnchor(text, 'a-3')).toBeNull();
  });

  it('removes HTML tags from the heading text', () => {
    expect(findAnchor('# Press <kbd>Ctrl</kbd> <a id="k"></a>\n', 'press-ctrl')).toBe(0);
  });

  it('finds headings in quotes and lists and multi-line Setext headings; not in front matter or HTML blocks', () => {
    const text = '---\n# yaml comment\n---\n\n> # Quoted\n\n- ## Listed\n\none\ntwo\n===\n\n<div>\n# Html\n</div>\n';
    expect(findAnchor(text, 'yaml-comment')).toBeNull();
    expect(findAnchor(text, 'quoted')).toBe(text.indexOf('# Quoted'));
    expect(findAnchor(text, 'listed')).toBe(text.indexOf('## Listed'));
    expect(findAnchor(text, 'onetwo')).toBe(text.indexOf('one\n'));
    expect(findAnchor(text, 'html')).toBeNull();
  });

  it('does not match a heading inside fenced code, user-content- or a missing id', () => {
    expect(findAnchor('```\n# Fake\n```\n', 'fake')).toBeNull();
    expect(findAnchor('# X\n', 'user-content-x')).toBeNull();
    expect(findAnchor('# X\n', 'nope')).toBeNull();
  });
});

/*
 * Reference: one full parse of the document (the result the line scan must give). Headings in
 * document order with their slugs; `<a id|name>` matches by line outside fenced code.
 */
function reference(text: string): { headings: Map<string, number>; anchors: Map<string, number> } {
  const tree = markdownParser.parse(text);
  const headings = new Map<string, number>();
  const occurrences = new Map<string, number>();
  tree.iterate({
    enter: (ref) => {
      if (!ref.name.startsWith('ATXHeading') && !ref.name.startsWith('SetextHeading')) return undefined;
      let rendered = '';
      let at = ref.from;
      const walk = (n: SyntaxNode): void => {
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (['HeaderMark', 'EmphasisMark', 'CodeMark', 'StrikethroughMark', 'HTMLTag', 'LinkMark', 'LinkTitle'].includes(c.name) || (c.name === 'URL' && (n.name === 'Link' || n.name === 'Image'))) {
            rendered += text.slice(at, c.from);
            at = c.to;
          } else {
            walk(c);
          }
        }
      };
      walk(ref.node);
      const base = decodeEntities(rendered + text.slice(at, ref.to))
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
        .replace(/ /g, '-');
      let s = base;
      while (occurrences.has(s)) {
        const k = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, k);
        s = `${base}-${k}`;
      }
      occurrences.set(s, 0);
      headings.set(s, ref.from);
      return false;
    },
  });
  const anchors = new Map<string, number>();
  let from = 0;
  for (const line of text.split('\n')) {
    for (const m of line.matchAll(/<a\s(?:[^>]*\s)?(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const id = m[1] ?? m[2] ?? '';
      const pos = from + m.index;
      let fenced = false;
      for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n; n = n.parent) if (n.name === 'FencedCode') fenced = true;
      if (!fenced && !anchors.has(id) && !id.includes('%')) anchors.set(id, pos);
    }
    from += line.length + 1;
  }
  return { headings, anchors };
}

describe('findAnchor on the corpus', () => {
  const root = fileURLToPath(new URL('../../../src/test/resources/corpus/', import.meta.url));
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return files(p);
      return f.endsWith('.md') && statSync(p).size < 300_000 ? [p] : [];
    });
  for (const file of files(root)) {
    it(`gives the full-parse result: ${file.slice(root.length)}`, () => {
      const text = readFileSync(file, 'utf8');
      const doc = Text.of(text.split('\n'));
      const { headings, anchors } = reference(text);
      for (const [id, pos] of anchors) expect(findInDoc(doc, id), `<a> ${id}`).toBe(pos);
      for (const [id, pos] of headings) {
        if (!anchors.has(id) && !id.includes('%')) expect(findInDoc(doc, id), `heading ${id}`).toBe(pos);
      }
    });
  }
});
