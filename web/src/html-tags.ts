/*
 * Tag balance of a raw HTML block and the inline HTML patterns (no DOM: runs in Node for L1). The
 * sanitizer (heavy/html.ts) keeps a block as source when a tag is not closed: a tag counter on the
 * source, before DOMPurify.
 */
import type { SyntaxNode } from '@lezer/common';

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

/*
 * Inline HTML (`HTMLTag` nodes in paragraphs, headings and table cells): fixed patterns only, no
 * DOM. A tag that does not match a pattern exactly (another attribute, another tag) stays source.
 */

/** Tags shown as their content with the class `md-html-<tag>`. */
const FORMAT = new Set(['kbd', 'sub', 'sup', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'mark', 'small', 'code']);

const OPEN = /^<([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>$/;
const CLOSE = /^<\/([a-zA-Z][a-zA-Z0-9]*)\s*>$/;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const IMG_ATTRS = new Set(['src', 'alt', 'width', 'height']);

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NAMED_COLOR = /^[a-z]+$/i;
const FUNCTION_COLOR = /^(?:rgba?|hsla?)\([\d.%,/\s-]+\)$/i;
const STYLE_PROPERTIES = new Set(['color', 'background-color']);

/** `value` trimmed when it is a CSS color (name, hex, `rgb()`/`hsl()` with numbers only), else `null`: no `url()`. */
export function cssColor(value: string): string | null {
  const color = value.trim();
  return HEX_COLOR.test(color) || NAMED_COLOR.test(color) || FUNCTION_COLOR.test(color) ? color : null;
}

/**
 * `style` rebuilt from its `color` and `background-color` declarations, or `null` when it has
 * another property, a value that is not a color, or no declaration.
 */
export function colorStyle(style: string): string | null {
  const out: string[] = [];
  for (const declaration of style.split(';')) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(':');
    if (colon < 0) return null;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const color = cssColor(declaration.slice(colon + 1));
    if (!STYLE_PROPERTIES.has(property) || color === null) return null;
    out.push(`${property}: ${color}`);
  }
  return out.length > 0 ? out.join('; ') : null;
}

/** An `HTMLTag` node: its range and its source. */
export interface HtmlTag {
  from: number;
  to: number;
  text: string;
}

/** A source range. */
export interface TagRange {
  from: number;
  to: number;
}

/**
 * A matched inline HTML construct. `mark`: `<kbd>`…`</kbd>` and the other format tags (`cls` =
 * `md-html-<tag>`), `<span style>` and `<font color>` with a checked `style` (`colorStyle`);
 * `link`: `<a href>`…`</a>`; `anchor`: empty `<a id>`/`<a name>` and its `</a>`;
 * `br`: `<br>`; `img`: a single `<img>` tag.
 */
export type InlineHtml =
  | { kind: 'mark'; open: TagRange; close: TagRange; cls: string; style?: string }
  | { kind: 'link'; open: TagRange; close: TagRange; href: string }
  | { kind: 'anchor'; open: TagRange; close: TagRange }
  | { kind: 'br'; open: TagRange }
  | { kind: 'img'; open: TagRange; src: string; alt: string };

type Parsed =
  | { kind: 'open'; name: string; style?: string }
  | { kind: 'link'; href: string }
  | { kind: 'anchor' }
  | { kind: 'close'; name: string }
  | { kind: 'br' }
  | { kind: 'img'; src: string; alt: string };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** `value` with the named entities `&amp; &lt; &gt; &quot; &apos;` and numeric entities decoded (others stay). */
export function decodeEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (m, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name] ?? m;
    const code = dec !== undefined ? Number(dec) : parseInt(hex ?? '', 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** Attributes of a tag; `null` when a name occurs twice. */
function attrs(src: string): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const m of src.matchAll(ATTR)) {
    const name = (m[1] ?? '').toLowerCase();
    if (out.has(name)) return null;
    out.set(name, decodeEntities(m[2] ?? m[3] ?? ''));
  }
  return out;
}

/** The pattern that `text` matches, or `null`. */
function parseTag(text: string): Parsed | null {
  const close = CLOSE.exec(text);
  if (close) return { kind: 'close', name: (close[1] ?? '').toLowerCase() };
  const m = OPEN.exec(text);
  if (!m) return null;
  const name = (m[1] ?? '').toLowerCase();
  const a = attrs(m[2] ?? '');
  const selfClosing = m[3] === '/';
  if (!a) return null;
  if (name === 'br') return a.size === 0 ? { kind: 'br' } : null;
  if (name === 'img') {
    const src = a.get('src');
    if (src === undefined || [...a.keys()].some((k) => !IMG_ATTRS.has(k))) return null;
    return { kind: 'img', src, alt: a.get('alt') ?? '' };
  }
  if (selfClosing) return null;
  if (FORMAT.has(name)) return a.size === 0 ? { kind: 'open', name } : null;
  if (name === 'span' || name === 'font') return colorTag(name, a);
  if (name !== 'a' || a.size !== 1) return null;
  const href = a.get('href');
  if (href !== undefined) return { kind: 'link', href };
  const id = a.get('id') ?? a.get('name');
  return id !== undefined && /^[\w.-]+$/.test(id) ? { kind: 'anchor' } : null;
}

/** `<span style>` or `<font color>` as its only attribute, with a color style; else `null`. */
function colorTag(name: string, a: Map<string, string>): Parsed | null {
  if (a.size !== 1) return null;
  let style: string | null = null;
  if (name === 'span' && a.has('style')) style = colorStyle(a.get('style') ?? '');
  if (name === 'font' && a.has('color')) style = colorStyle(`color: ${a.get('color') ?? ''}`);
  return style === null ? null : { kind: 'open', name, style };
}

/**
 * The inline HTML constructs of the `HTMLTag` nodes `tags` of one parent block, in document order.
 * A pair matches only when the open and the close tag have the same name, in this order, with no
 * other tag between them (so nested pairs only match the innermost). An anchor has no content.
 */
export function inlineHtmlPairs(tags: readonly HtmlTag[]): InlineHtml[] {
  const out: InlineHtml[] = [];
  const parsed = tags.map((t) => parseTag(t.text));
  for (const [i, tag] of tags.entries()) {
    const p = parsed[i];
    if (!p) continue;
    const open = { from: tag.from, to: tag.to };
    if (p.kind === 'br') out.push({ kind: 'br', open });
    else if (p.kind === 'img') out.push({ kind: 'img', open, src: p.src, alt: p.alt });
    if (p.kind !== 'open' && p.kind !== 'link' && p.kind !== 'anchor') continue;
    const next = tags[i + 1];
    const c = parsed[i + 1];
    if (!next || c?.kind !== 'close' || c.name !== (p.kind === 'open' ? p.name : 'a')) continue;
    const close = { from: next.from, to: next.to };
    if (p.kind === 'open') out.push({ kind: 'mark', open, close, cls: `md-html-${p.name}`, style: p.style });
    else if (p.kind === 'link') out.push({ kind: 'link', open, close, href: p.href });
    else if (tag.to === next.from) out.push({ kind: 'anchor', open, close });
  }
  return out;
}

/** The constructs of the `HTMLTag` descendants of `block` (a paragraph, heading or table cell). */
export function inlineHtmlOf(block: SyntaxNode, text: (from: number, to: number) => string): InlineHtml[] {
  const tags: HtmlTag[] = [];
  const walk = (node: SyntaxNode): void => {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name === 'HTMLTag') tags.push({ from: c.from, to: c.to, text: text(c.from, c.to) });
      else walk(c);
    }
  };
  walk(block);
  return inlineHtmlPairs(tags);
}
