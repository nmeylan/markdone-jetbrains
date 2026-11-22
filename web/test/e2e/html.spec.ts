import { expect, gotoHarness, readCorpus, test } from './fixtures';
import { frames } from './helpers';

/*
 * L2 raw HTML sanitizer (src/heavy/html.ts) in Chromium with the page CSP: each block of
 * security/html-sanitizer.md keeps only the allowlist, per tag; no `<a>`; image URLs only from
 * https://markdone.local/ (or the placeholder); nothing runs.
 */

const TAGS = new Set(
  'p div span br hr b strong i em u s del ins mark small kbd sub sup code pre blockquote h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption details summary img a picture source center'.split(' '),
);
const ATTRS: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'alt', 'width', 'height'],
  source: ['srcset', 'media'],
  td: ['colspan', 'rowspan', 'valign'],
  th: ['colspan', 'rowspan', 'valign'],
  tr: ['valign'],
  details: ['open'],
  ol: ['start', 'type'],
};

/** Attributes the post-processing sets: `span.md-link[data-href]`, the image placeholder. */
function allowed(tag: string, cls: string | null, attr: string): boolean {
  if (attr === 'title' || attr === 'align' || ATTRS[tag]?.includes(attr)) return true;
  if (tag === 'span' && cls === 'md-link') return attr === 'class' || attr === 'data-href';
  return tag === 'span' && cls === 'md-img md-img-placeholder' && attr === 'class';
}

interface Out {
  html: string | null;
  els: { tag: string; cls: string | null; attrs: [string, string][] }[];
}

test('sanitizer: html-sanitizer.md keeps only allowlisted tags and per-tag attributes, no <a>, local images, nothing runs', async ({ page, guard }) => {
  /*
   * DOMPurify's inert document has the page CSP: Chromium reports the inline handlers and the
   * <base href> when it parses them. Nothing runs, and the sanitizer removes both.
   */
  guard.expectedViolations.push('script-src-attr inline', 'base-uri https://evil.example/');
  await gotoHarness(page);
  const blocks = readCorpus('security/html-sanitizer.md')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .filter((b) => b.startsWith('<'));
  const out: Out[] = await page.evaluate(async (srcs) => {
    const host = document.createElement('div');
    host.id = 'html-sanitizer';
    document.body.append(host);
    const res: Out[] = [];
    for (const src of srcs) {
      const frag = await window.__harness.sanitizeHtml(src, 'd1', false);
      if (!frag) {
        res.push({ html: null, els: [] });
        continue;
      }
      const box = document.createElement('div');
      box.append(frag);
      host.append(box);
      res.push({
        html: box.innerHTML,
        els: Array.from(box.querySelectorAll('*'), (e) => ({ tag: e.nodeName.toLowerCase(), cls: e.getAttribute('class'), attrs: Array.from(e.attributes, (a) => [a.name, a.value] as [string, string]) })),
      });
    }
    return res;
  }, blocks);
  await frames(page, 3);

  for (const [i, r] of out.entries()) {
    for (const e of r.els) {
      expect(TAGS.has(e.tag), `${blocks[i]} -> <${e.tag}>`).toBe(true);
      expect(e.tag, blocks[i]).not.toBe('a');
      for (const [name, value] of e.attrs) {
        expect(allowed(e.tag, e.cls, name), `${blocks[i]} -> <${e.tag} ${name}>`).toBe(true);
        if (name === 'src' || name === 'srcset') expect(value, blocks[i]).toMatch(/^https:\/\/markdone\.local\//);
      }
    }
  }
  const html = (start: string) => out[blocks.findIndex((b) => b.startsWith(start))]?.html;
  expect(html('<div style')).toBe('<div title="kept" align="center">styled <b>bold</b></div>');
  expect(html('<p width')).toBe('<p align="right">paragraph with width</p>');
  expect(html('<span on')).toBe('<span>handlers</span>');
  expect(html('<img src="logo.png"')).toBe('<img src="https://markdone.local/file/d1/logo.png" alt="local" width="10" height="10">');
  expect(html('<img src="https://evil')).toBe('<span class="md-img md-img-placeholder" title="remote">https://evil.example/remote.png</span>');
  expect(html('<img srcset')).toBe('<img src="https://markdone.local/file/d1/a.png">');
  expect(out.flatMap((r) => r.els).filter((e) => e.tag === 'img' && e.attrs.some(([n]) => n === 'srcset'))).toEqual([]);
  expect(html('<picture>')).toBe('<picture><source srcset="https://markdone.local/file/d1/dark.png"><img src="https://markdone.local/file/d1/light.png" alt="pic"></picture>');
  expect(html('<a href="https://example.com/"')).toBe('<span class="md-link" data-href="https://example.com/">target link</span>');
  expect(html('<a href="javascript:')).toBe('<span class="md-link">js link</span>');
  expect(html('<a href="#top"')).toBe('<span class="md-link" data-href="#top">anchor</span>');
  expect(html('<a href="javas&#x09;')).toBe('<span class="md-link">tab in scheme</span>');
  expect(html('<details')).toBe('<details open=""><summary>more</summary>hidden</details>');
  expect(html('<script>')).toBeNull();
  expect(html('<meta')).toBeNull();
  expect(html('<iframe')).toBeNull();
  expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  expect(await page.evaluate(() => document.querySelectorAll('#html-sanitizer :is(a, script, iframe, object, form, svg, math, style, link, meta, base)').length)).toBe(0);
});

test('sanitizer: its per-tag hook does not reach Mermaid; Mermaid hooks leave no <a>, target or rel', async ({ page, guard }) => {
  void guard;
  test.setTimeout(60_000);
  await gotoHarness(page);
  // Our hook first: if it stayed installed, Mermaid's own DOMPurify call would lose its SVG attributes.
  expect(await page.evaluate(async () => (await window.__harness.sanitizeHtml('<p title="t">x</p>', 'd1', false)) !== null)).toBe(true);
  const doc = ['```mermaid', 'flowchart LR', '  A["start"] --> B["end"]', '```', '', 'end'].join('\n');
  await page.evaluate((t) => window.__harness.load('d1', t), doc);
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), doc.length);
  await page.waitForFunction(() => document.querySelector('.md-mermaid svg') !== null && !document.querySelector('.md-mermaid-pending'), null, { timeout: 30_000, polling: 'raf' });
  const svg = await page.evaluate(() => {
    const s = document.querySelector('.md-mermaid svg') as SVGSVGElement;
    return { viewBox: s.getAttribute('viewBox'), id: s.id, classes: s.querySelectorAll('[class]').length, paths: s.querySelectorAll('path[d]').length };
  });
  expect(svg.viewBox).toBeTruthy();
  expect(svg.id).toMatch(/^markdone-mermaid-/);
  expect(svg.classes).toBeGreaterThan(0);
  expect(svg.paths).toBeGreaterThan(0);
  // Mermaid's hooks are now installed on the shared DOMPurify instance.
  const html = await page.evaluate(async () => {
    const frag = await window.__harness.sanitizeHtml('<a href="x.md" target="_blank" rel="noopener">t</a>', 'd1', false);
    const box = document.createElement('div');
    if (frag) box.append(frag);
    return { html: box.innerHTML, bad: box.querySelectorAll('a, [target], [rel]').length };
  });
  expect(html).toEqual({ html: '<span class="md-link" data-href="x.md">t</span>', bad: 0 });
});
