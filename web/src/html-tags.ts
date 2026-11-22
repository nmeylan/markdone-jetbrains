/*
 * Tag balance of a raw HTML block (no DOM: runs in Node for L1). The sanitizer (heavy/html.ts)
 * keeps a block as source when a tag is not closed: a tag counter on the source, before DOMPurify.
 */

/** Tags without an end tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** Tags whose end tag is optional in HTML. */
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot']);

/**
 * Names (lower case) of the tags opened in `src` and not closed, in order of first open.
 * Void tags, tags with an optional end tag and comments are ignored. A closing tag without an
 * open tag is ignored.
 */
export function unclosedTags(src: string): string[] {
  const open = new Map<string, number>();
  const text = src.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const m of text.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*)?\/?>/g)) {
    const name = (m[2] ?? '').toLowerCase();
    if (VOID.has(name) || OPTIONAL_END.has(name)) continue;
    const n = open.get(name) ?? 0;
    if (m[1]) {
      if (n > 0) open.set(name, n - 1);
    } else {
      open.set(name, n + 1);
    }
  }
  return [...open].filter(([, n]) => n > 0).map(([name]) => name);
}
