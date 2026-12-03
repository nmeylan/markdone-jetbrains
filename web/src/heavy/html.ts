/*
 * Raw HTML blocks: the allowlist sanitizer. Lazy chunk (shares the DOMPurify chunk with Mermaid).
 *
 * - DOMPurify with RETURN_DOM_FRAGMENT, the tags of `TAGS` and the union of the attributes of
 *   `ATTRS` (allowlist). An `uponSanitizeAttribute` hook removes an attribute that is not allowed
 *   on its tag. The hook is added and removed around each call: Mermaid's config is not affected.
 *   Mermaid's own permanent hooks also run here; the post-processing removes what they leave.
 * - DOMPurify parses in its inert document and the fragment stays there (no image loads before
 *   the post-processing). This code never assigns innerHTML.
 * - Post-processing (DOM APIs): `src` and the first `srcset` candidate go through `resolveImage`
 *   (a `source` without a usable URL is removed, an `img` becomes the placeholder text); each `a`
 *   becomes `span.md-link` with `data-href` (no `<a>` in the page, nothing navigates). `id` and
 *   `name` are not allowed (no DOM clobbering).
 * - `style` (`span`, `div`) and `font color` are rewritten by the hook to their checked colors
 *   (`colorStyle`, `cssColor`), or removed: no other CSS property, no `url()`.
 * - `null` (the block stays as source): source > 20 000 chars, a tag not closed (`unclosedTags`),
 *   or a result without element and text.
 * - Cache: fragment per (docId, remote images, source key), weight = source length; callers get a
 *   deep clone.
 */
import DOMPurify from 'dompurify';

import { colorStyle, cssColor, unclosedTags } from '../html-tags';
import { resolveImage } from '../images';
import { Lru, keyOf } from './cache';

const MAX_SOURCE = 20_000;

const TAGS = 'p div span br hr b strong i em u s del ins mark small kbd sub sup code pre blockquote h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption details summary img a picture source center font'.split(' ');

/** Attributes per tag, in addition to `COMMON`. */
const ATTRS: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'alt', 'width', 'height'],
  source: ['srcset', 'media'],
  td: ['colspan', 'rowspan', 'valign'],
  th: ['colspan', 'rowspan', 'valign'],
  tr: ['valign'],
  details: ['open'],
  ol: ['start', 'type'],
  span: ['style'],
  div: ['style'],
  font: ['color'],
};
const COMMON = ['title', 'align'];

const allowed = (tag: string, attr: string): boolean => COMMON.includes(attr) || (ATTRS[tag]?.includes(attr) ?? false);

const PURIFY = {
  ALLOWED_TAGS: TAGS,
  ALLOWED_ATTR: [...new Set([...COMMON, ...Object.values(ATTRS).flat()])],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_DOM_FRAGMENT: true as const,
};

function perTag(node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }): void {
  if (!allowed(node.nodeName.toLowerCase(), data.attrName)) {
    data.keepAttr = false;
    return;
  }
  const value = checkedValue(data.attrName, data.attrValue);
  if (value === null) data.keepAttr = false;
  else data.attrValue = value;
}

/** The value to keep: colors checked for `style` and `color`, others as is; `null` to remove it. */
function checkedValue(name: string, value: string): string | null {
  if (name === 'style') return colorStyle(value);
  if (name === 'color') return cssColor(value);
  return value;
}

/** <= 500 blocks, <= 1 Mi source chars. */
const cache = new Lru<DocumentFragment | null>(500, 1 << 20);

/** The sanitized block as a fragment to insert, or null to show the source. */
export function sanitizeHtml(src: string, docId: string, remoteImages: boolean): DocumentFragment | null {
  const frag = cached(src, docId, remoteImages);
  return frag && (frag.cloneNode(true) as DocumentFragment);
}

/** True when `sanitizeHtml` returns a fragment for the block (no clone). */
export function rendersHtml(src: string, docId: string, remoteImages: boolean): boolean {
  return cached(src, docId, remoteImages) !== null;
}

function cached(src: string, docId: string, remoteImages: boolean): DocumentFragment | null {
  if (src.length > MAX_SOURCE) return null;
  const key = `${remoteImages ? 1 : 0}${docId}\n${keyOf(src)}`;
  let frag = cache.get(key);
  if (frag === undefined) {
    frag = unclosedTags(src).length > 0 ? null : sanitize(src, docId, remoteImages);
    cache.set(key, frag, src.length);
  }
  return frag;
}

function sanitize(src: string, docId: string, remoteImages: boolean): DocumentFragment | null {
  DOMPurify.addHook('uponSanitizeAttribute', perTag);
  let frag: DocumentFragment;
  try {
    frag = DOMPurify.sanitize(src, PURIFY) as unknown as DocumentFragment;
  } finally {
    DOMPurify.removeHook('uponSanitizeAttribute', perTag);
  }
  const doc = frag.ownerDocument;
  // Attributes left by other hooks (Mermaid: `target`, `rel` on `a`).
  for (const el of Array.from(frag.querySelectorAll('*'))) {
    const tag = el.nodeName.toLowerCase();
    for (const name of el.getAttributeNames()) if (!allowed(tag, name)) el.removeAttribute(name);
  }
  for (const el of Array.from(frag.querySelectorAll('[srcset]'))) {
    // Only the first candidate URL (no descriptor); a URL can contain `,` (data:), not spaces.
    const first = (/^\s*(\S+)/.exec(el.getAttribute('srcset') ?? '')?.[1] ?? '').replace(/,+$/, '');
    const r = resolveImage(first, docId, remoteImages);
    if (r.kind === 'url') el.setAttribute('srcset', r.url);
    else if (el.nodeName.toLowerCase() === 'source') el.remove();
    else el.removeAttribute('srcset');
  }
  for (const el of Array.from(frag.querySelectorAll('[src]'))) {
    const r = resolveImage(el.getAttribute('src') ?? '', docId, remoteImages);
    if (r.kind === 'url') {
      el.setAttribute('src', r.url);
    } else if (el.nodeName.toLowerCase() === 'source') {
      el.remove();
    } else {
      // As a Markdown image that is not loaded: the URL as text.
      const span = doc.createElement('span');
      span.className = 'md-img md-img-placeholder';
      span.textContent = r.text;
      const alt = el.getAttribute('alt');
      if (alt) span.title = alt;
      el.replaceWith(span);
    }
  }
  for (const a of Array.from(frag.querySelectorAll('a'))) {
    const span = doc.createElement('span');
    span.className = 'md-link';
    const href = a.getAttribute('href');
    if (href !== null) span.dataset.href = href;
    span.append(...Array.from(a.childNodes));
    a.replaceWith(span);
  }
  return frag.childElementCount === 0 && !(frag.textContent ?? '').trim() ? null : frag;
}
