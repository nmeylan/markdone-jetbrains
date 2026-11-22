/*
 * Target of a `#id` link in the document (no DOM: runs in Node for L1). One line scan of the
 * document per call (a click), never on typing; only heading lines are parsed.
 */
import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

import { decodeEntities } from './html-tags';
import { markdownParser } from './language';
import { cleanState, frontMatterEnd, scanLine } from './windowed/boundaries';

/** Nodes that are not part of the rendered heading text. */
const HIDDEN = new Set(['HeaderMark', 'EmphasisMark', 'CodeMark', 'StrikethroughMark', 'HTMLTag', 'LinkMark', 'LinkTitle']);

/** A line that can be an ATX heading (after quote and list markers). */
const ATX_LINE = /^[ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+[ \t>]*)*#{1,6}(?:[ \t]|$)/;

/** A line that can be a Setext underline (after quote markers). */
const SETEXT_LINE = /^[ \t>]*(?:=+|-+)[ \t]*$/;

const DOLLAR = 36;

/** GitHub slug of a rendered heading text (without the duplicate suffix). */
function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** Rendered text of the heading `node` in `src`: marks, HTML tags and link URLs removed, entities decoded. */
function headingText(node: SyntaxNode, src: string): string {
  let rendered = '';
  let at = node.from;
  const walk = (n: SyntaxNode): void => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (HIDDEN.has(c.name) || (c.name === 'URL' && (n.name === 'Link' || n.name === 'Image'))) {
        rendered += src.slice(at, c.from);
        at = c.to;
      } else {
        walk(c);
      }
    }
  };
  walk(node);
  return decodeEntities(rendered + src.slice(at, node.to));
}

/** Headings of `src` whose type matches `kind`: [offset in `src`, rendered text]. */
function headingsIn(src: string, kind: string): [number, string][] {
  const out: [number, string][] = [];
  // A leading line break: a `---` at the start of `src` is not front matter.
  const text = `\n${src}`;
  markdownParser.parse(text).iterate({
    enter: (ref) => {
      if (!ref.name.startsWith(kind)) return undefined;
      out.push([ref.from - 1, headingText(ref.node, text)]);
      return false;
    },
  });
  return out;
}

/**
 * Position of the target of `#fragment` in `doc`, or `null`. The fragment is percent-decoded when
 * it can be. The target is the first `<a id="…">` or `<a name="…">` outside fenced code, else
 * the first heading whose GitHub slug (with a `-1`, `-2` suffix for duplicates) is the id.
 */
export function findAnchor(doc: Text, fragment: string): number | null {
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    // Not valid percent-encoding: the fragment as written.
  }
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Case-sensitive value; tag and attribute names in any case, after white space (not `data-id`).
  const tag = new RegExp(`<[aA]\\s(?:[^>]*\\s)?(?:[iI][dD]|[nN][aA][mM][eE])\\s*=\\s*(?:"${escaped}"|'${escaped}')`);
  const bodyStart = frontMatterEnd(doc);
  const st = cleanState();
  const occurrences = new Map<string, number>();
  let headingAt: number | null = null;
  /* Start of the current run of paragraph-like lines (a Setext heading text). */
  let runStart = -1;
  const addHeading = (pos: number, text: string): void => {
    const base = slug(text);
    let s = base;
    while (occurrences.has(s)) {
      const n = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, n);
      s = `${base}-${n}`;
    }
    occurrences.set(s, 0);
    if (headingAt === null && s === id) headingAt = pos;
  };
  for (let n = 1, next = doc.line(1); n <= doc.lines; n++) {
    const line = next;
    if (n < doc.lines) next = doc.line(n + 1);
    const fenceBefore = st.fence !== null && st.fence.ch !== DOLLAR;
    const codeBefore = st.fence !== null || st.html !== null;
    if (line.from >= bodyStart) scanLine(line.text, st, n < doc.lines ? next.text : undefined);
    const fenced = fenceBefore || (st.fence !== null && st.fence.ch !== DOLLAR);
    if (!fenced) {
      const m = tag.exec(line.text);
      if (m) return line.from + m.index;
    }
    if (headingAt !== null || line.from < bodyStart || codeBefore || st.fence !== null || st.html !== null) {
      runStart = -1;
      continue;
    }
    if (/^[ \t>]*$/.test(line.text)) {
      runStart = -1;
    } else if (ATX_LINE.test(line.text)) {
      for (const [at, text] of headingsIn(line.text, 'ATXHeading')) addHeading(line.from + at, text);
      runStart = -1;
    } else if (runStart >= 0 && SETEXT_LINE.test(line.text)) {
      const src = doc.sliceString(runStart, line.to);
      const found = headingsIn(src, 'SetextHeading');
      for (const [at, text] of found) addHeading(runStart + at, text);
      runStart = found.length ? -1 : runStart;
    } else if (runStart < 0) {
      runStart = line.from;
    }
  }
  return headingAt;
}
