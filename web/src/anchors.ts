/*
 * Target of a `#id` link in the document (no DOM: runs in Node for L1). One parse of the document
 * text per call (a click), never on typing.
 */
import type { SyntaxNode } from '@lezer/common';

import { markdownParser } from './language';

/** Nodes that are not part of the rendered heading text. */
const HIDDEN = new Set(['HeaderMark', 'EmphasisMark', 'CodeMark', 'StrikethroughMark', 'HTMLTag', 'LinkMark', 'URL', 'LinkTitle']);

/** GitHub slug of a rendered heading text (without the duplicate suffix). */
function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/**
 * Position of the target of `#id` in `text`, or `null`: the first `<a id="id">` or `<a name="id">`
 * outside fenced code, else the first heading whose GitHub slug (with a `-1`, `-2` suffix for
 * duplicates) is `id`.
 */
export function findAnchor(text: string, id: string): number | null {
  const tree = markdownParser.parse(text);
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tag = new RegExp(`<a\\s[^>]*?\\b(?:id|name)\\s*=\\s*(?:"${escaped}"|'${escaped}')`, 'gi');
  for (const m of text.matchAll(tag)) {
    let fenced = false;
    for (let n: SyntaxNode | null = tree.resolveInner(m.index, 1); n; n = n.parent) if (n.name === 'FencedCode') fenced = true;
    if (!fenced) return m.index;
  }
  // github-slugger: a duplicate gets the next free `-<count>` suffix.
  const occurrences = new Map<string, number>();
  let found: number | null = null;
  tree.iterate({
    enter: (ref) => {
      if (found !== null) return false;
      if (!ref.name.startsWith('ATXHeading') && !ref.name.startsWith('SetextHeading')) return undefined;
      let rendered = '';
      let at = ref.from;
      const walk = (node: SyntaxNode): void => {
        for (let c = node.firstChild; c; c = c.nextSibling) {
          if (!HIDDEN.has(c.name)) {
            walk(c);
            continue;
          }
          rendered += text.slice(at, c.from);
          at = c.to;
        }
      };
      walk(ref.node);
      rendered += text.slice(at, ref.to);
      const base = slug(rendered);
      let s = base;
      while (occurrences.has(s)) {
        const n = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, n);
        s = `${base}-${n}`;
      }
      occurrences.set(s, 0);
      if (s === id) found = ref.from;
      return false;
    },
  });
  return found;
}
