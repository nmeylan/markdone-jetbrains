import { expect, gotoHarness, idle, openHarness, readCorpus, test } from './fixtures';
import { frames, sent } from './helpers';

/*
 * L2 raw HTML sanitizer (src/heavy/html.ts) in Chromium with the page CSP: each block of
 * security/html-sanitizer.md keeps only the allowlist, per tag; no `<a>`; image URLs only from
 * https://markdone.local/ (or the placeholder); nothing runs.
 */

const TAGS = new Set(
  'p div span br hr b strong i em u s del ins mark small kbd sub sup code pre blockquote h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr th td caption details summary img a picture source center font'.split(' '),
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
  span: ['style'],
  div: ['style'],
  font: ['color'],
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
  expect(html('<span style')).toBe('<span style="color: #c00; background-color: rgb(255, 240, 0)">colored</span>');
  expect(html('<font color="green"')).toBe('<font color="green">font</font>');
  expect(html('<font color="url')).toBe('<font>bad color</font>');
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

/* L2 HTML block widget (live-preview.ts `HtmlWidget`) on styles/html-blocks.md. */

/** The rendered (not source) HTML block widget that contains `text`. */
const rendered = (page: import('@playwright/test').Page, text: string) => page.locator('.md-html:not(.md-html-source)', { hasText: text });

test('blocks: html-blocks.md renders div/p align, img, quote and list blocks; a float stays in the widget; details with Markdown stays source', async ({ page, guard }) => {
  void guard;
  await openHarness(page, readCorpus('styles/html-blocks.md'));
  await expect(rendered(page, 'bold in html')).toHaveCount(1);
  await expect(page.locator('.md-html div[align="center"] b')).toHaveText('bold in html');
  const logo = page.locator('.md-html div[align="center"] img[alt="logo"]');
  await expect(logo).toHaveAttribute('src', /^https:\/\/markdone\.local\/file\/d1\//);
  await expect(logo).toHaveAttribute('width', '40');
  // Width and height set: the height goes, CSS keeps the aspect.
  await expect(logo).not.toHaveAttribute('height');
  await expect(page.locator('.md-html p[align="right"]')).toHaveText('right aligned without end tag');
  // Quote marks and list indentation are not part of the widget.
  await expect(rendered(page, 'quoted html')).toHaveText('quoted html');
  await expect(rendered(page, 'listed html')).toHaveText('listed html');
  // `<details>` followed by Markdown is not closed in its block: the source.
  await expect(page.locator('.cm-content')).toContainText('<summary>Summary</summary>');
  await expect(page.locator('.md-html summary')).toHaveText(['More html']);
  const float = page.locator('.md-html img[alt="float"]');
  await expect.poll(() => float.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await frames(page, 2);
  const box = await float.evaluate((e) => ({
    float: getComputedStyle(e).float,
    img: e.getBoundingClientRect().bottom,
    widget: (e.closest('.md-html') as HTMLElement).getBoundingClientRect().bottom,
  }));
  expect(box.float).toBe('right');
  expect(box.widget).toBeGreaterThanOrEqual(box.img);
  // `height` alone stays: in a column narrower than the image, it keeps the height and is fitted (16x16 logo, 100 px high).
  const tall = page.locator('.md-html img[alt="height only"]');
  await expect.poll(() => tall.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await tall.evaluate((e) => ((e.closest('.md-html') as HTMLElement).style.width = '40px'));
  const fit = await tall.evaluate((e) => ({ width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height, objectFit: getComputedStyle(e).objectFit }));
  expect(fit).toEqual({ width: 40, height: 100, objectFit: 'contain' });
});

test('blocks: a click on a summary toggles its details and the block stays rendered', async ({ page, guard }) => {
  void guard;
  await openHarness(page, readCorpus('styles/html-blocks.md'));
  const details = page.locator('.md-html details', { hasText: 'More html' });
  await expect(details).toHaveJSProperty('open', false);
  await details.locator('summary').click();
  await expect(details).toHaveJSProperty('open', true);
  await frames(page, 2);
  await expect(rendered(page, 'hidden html')).toBeVisible();
  await details.locator('summary').click();
  await expect(details).toHaveJSProperty('open', false);
  await expect(rendered(page, 'More html')).toHaveCount(1);
});

test('blocks: with double-click edit, a click keeps the block rendered; a double-click shows its source', async ({ page, guard }) => {
  void guard;
  await openHarness(page, readCorpus('styles/html-blocks.md'));
  await page.evaluate(() =>
    window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: true, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }),
  );
  await frames(page, 3);
  const block = rendered(page, 'bold in html');
  await block.locator('b').click();
  await frames(page, 2);
  await expect(block).toHaveCount(1);
  await block.locator('b').dblclick();
  await expect(block).toHaveCount(0);
  await expect(page.locator('.cm-line', { hasText: '<b>bold in html</b>' })).toBeVisible();
});

test('blocks: Ctrl/Cmd-click on a link in an HTML block sends link', async ({ page, guard }) => {
  void guard;
  await openHarness(page, readCorpus('styles/html-blocks.md'));
  const link = page.locator('.md-html .md-link[data-href]', { hasText: 'html link' });
  await link.click({ modifiers: ['ControlOrMeta'] });
  await idle(page);
  expect(await sent(page, 'link')).toEqual([{ type: 'link', docId: 'd1', href: 'https://example.com/html', kind: 'external' }]);
  await expect(rendered(page, 'html link')).toHaveCount(1);
});

test('anchors: Ctrl/Cmd-click on #x scrolls to <a id="x"> or to a heading; the caret does not move; no link sent', async ({ page, guard }) => {
  void guard;
  const filler = (tag: string) => Array.from({ length: 80 }, (_, i) => `${tag} filler ${i}`).join('\n\n');
  const text = `[to x](#x) <a href="#far-heading">to heading</a>\n\n<div><a href="#x">block to x</a></div>\n\n${filler('a')}\n\nTarget <a id="x"></a> here.\n\n${filler('b')}\n\n## Far heading\n\n${filler('c')}\n`;
  await openHarness(page, text);
  const caret = text.indexOf('a filler 1');
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), caret);
  await frames(page, 2);
  const top = async (locator: import('@playwright/test').Locator) => {
    await frames(page, 3);
    const box = await locator.boundingBox();
    const scroller = await page.locator('.cm-scroller').boundingBox();
    return Math.round((box?.y ?? -1e6) - (scroller?.y ?? 0));
  };
  const back = async () => {
    await page.locator('.cm-scroller').evaluate((s) => (s.scrollTop = 0));
    await frames(page, 3);
  };
  for (const [link, target] of [
    [page.locator('.md-link', { hasText: 'to x' }).first(), 'Target'],
    [page.locator('.md-link[data-href]', { hasText: 'to heading' }), 'Far heading'],
    [page.locator('.md-html .md-link[data-href]', { hasText: 'block to x' }), 'Target'],
  ] as const) {
    await link.click({ modifiers: ['ControlOrMeta'] });
    const y = await top(page.locator('.cm-line', { hasText: target }));
    expect(y, target).toBeGreaterThanOrEqual(-2);
    expect(y, target).toBeLessThan(40);
    expect(await page.evaluate(() => window.__harness.selection())).toEqual([[caret, caret]]);
    await back();
  }
  await idle(page);
  expect(await sent(page, 'link')).toEqual([]);
  expect(await sent(page, 'command')).toEqual([]);
});

test('setting: html off shows all HTML as source, no data-href; #anchor links still scroll; on renders it again', async ({ page, guard }) => {
  void guard;
  const filler = Array.from({ length: 80 }, (_, i) => `filler ${i}`).join('\n\n');
  const text = `[to x](#x) and <kbd>K</kbd> <a href="#x">raw link</a>\n\n<div><b>block html</b></div>\n\n| a | b |\n|---|---|\n| <kbd>T</kbd> | one<br>two |\n\nStart\n\n${filler}\n\nTarget <a id="x"></a> here.\n\n${filler}\n`;
  await openHarness(page, text);
  const html = (on: boolean) =>
    page.evaluate(
      (h) => window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: h, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }),
      on,
    );
  const caret = text.indexOf('Start');
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), caret);
  await expect(page.locator('.md-html-kbd')).toHaveCount(2);
  await html(false);
  await frames(page, 3);
  await expect(page.locator('.md-html')).toHaveCount(0);
  await expect(page.locator('[data-href]')).toHaveCount(0);
  await expect(page.locator('.md-html-kbd, .md-html-anchor')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('<kbd>K</kbd> <a href="#x">raw link</a>');
  await expect(page.locator('.cm-content')).toContainText('<div><b>block html</b></div>');
  await expect(page.locator('.md-table td')).toHaveText(['<kbd>T</kbd>', 'one<br>two']);
  await page.locator('.md-link', { hasText: 'to x' }).click({ modifiers: ['ControlOrMeta'] });
  await frames(page, 3);
  const box = await page.locator('.cm-line', { hasText: 'Target' }).boundingBox();
  const scroller = await page.locator('.cm-scroller').boundingBox();
  const y = Math.round((box?.y ?? -1e6) - (scroller?.y ?? 0));
  expect(y).toBeGreaterThanOrEqual(-2);
  expect(y).toBeLessThan(40);
  await expect(page.locator('.cm-line', { hasText: 'Target' })).toHaveText('Target <a id="x"></a> here.');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[caret, caret]]);
  await idle(page);
  expect(await sent(page, 'link')).toEqual([]);
  await page.locator('.cm-scroller').evaluate((s) => (s.scrollTop = 0));
  await html(true);
  await frames(page, 3);
  await expect(rendered(page, 'block html')).toHaveCount(1);
  await expect(page.locator('.md-html-kbd')).toHaveText(['K', 'T']);
  await expect(page.locator('.md-table td').last().locator('br')).toHaveCount(1);
});

/** Texts of the visible markers (tags on a revealed line). */
const markers = (page: import('@playwright/test').Page) => page.locator('.md-marker').allTextContents();

test('inline: <kbd>, <br> and <a id> in a heading render as decorations; tags show on the caret line; other tags stay source', async ({ page, guard }) => {
  void guard;
  const text = '# Title <a id="top"></a>\n\nPress <kbd>Ctrl</kbd>+<kbd>C</kbd> now.\n\nOne<br>two\n\nA <b onclick="x()">raw</b> tag.\n\nSee <a href="x.md">doc link</a>.\n\nA <kbd>Setext</kbd> heading\n---\n\nEnd.\n';
  await openHarness(page, text);
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), text.length - 1);
  await frames(page, 2);
  await expect(page.locator('.cm-line', { hasText: 'Press' }).locator('.md-html-kbd')).toHaveText(['Ctrl', 'C']);
  await expect(page.locator('.cm-line', { hasText: 'Press' })).toHaveText('Press Ctrl+C now.');
  await expect(page.locator('.md-h1 .md-html-anchor')).toHaveCount(1);
  await expect(page.locator('.md-h1')).toHaveText('Title');
  await expect(page.locator('.cm-line', { hasText: 'One' }).locator('span > br')).toHaveCount(1);
  await expect(page.locator('.cm-line', { hasText: 'One' })).toHaveText('Onetwo');
  await expect(page.locator('.md-html-source')).toHaveText(['<b onclick="x()">', '</b>']);
  await expect(page.locator('.md-link[data-href="x.md"]')).toHaveText('doc link');
  await expect(page.locator('.md-h2 .md-html-kbd')).toHaveText('Setext');
  expect(await markers(page)).toEqual([]);
  // Caret on a tag line: its tags show as markers; the content mark stays.
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), text.indexOf('now'));
  await frames(page, 2);
  expect(await markers(page)).toEqual(['<kbd>', '</kbd>', '<kbd>', '</kbd>']);
  await expect(page.locator('.cm-line', { hasText: 'Press' }).locator('.md-html-kbd')).toHaveText(['Ctrl', 'C']);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 2 }));
  await frames(page, 2);
  expect(await markers(page)).toEqual(['#', '<a id="top">', '</a>']);
  await expect(page.locator('.md-html-anchor')).toHaveCount(0);
  await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), text.indexOf('two'));
  await frames(page, 2);
  expect(await markers(page)).toEqual(['<br>']);
  await expect(page.locator('.cm-line', { hasText: 'One' }).locator('span > br')).toHaveCount(0);
});

test('inline: decorations are bounded by the visible range, not the document', async ({ page, guard }) => {
  void guard;
  test.setTimeout(60_000);
  const doc = (n: number) => Array.from({ length: n }, (_, i) => `Key <kbd>K${i}</kbd> and <sub>s</sub><br><a id="a${i}"></a> <b x="1">raw</b>\n`).join('\n');
  const measure = async (id: string, text: string) => {
    await page.evaluate(([d, t]) => window.__harness.load(d, t), [id, text] as const);
    await page.evaluate(() => window.__harness.resetStats());
    await page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), Math.floor(text.length / 2));
    await page.evaluate((p) => window.__harness.scrollTo(p), Math.floor(text.length / 2));
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, 400);
      await frames(page, 1);
    }
    await frames(page, 2);
    const s = await page.evaluate(() => window.__harness.stats());
    const kbd = await page.locator('.md-html-kbd').count();
    await page.evaluate((d) => window.__harness.close(d), id);
    return { nodes: s.maxBuildNodes, kbd };
  };
  await gotoHarness(page);
  const small = await measure('small', doc(1_000));
  const large = await measure('large', doc(50_000));
  console.log(`small ${JSON.stringify(small)}\nlarge ${JSON.stringify(large)}`);
  expect(small.kbd).toBeGreaterThan(0);
  expect(large.kbd).toBeGreaterThan(0);
  expect(large.kbd).toBeLessThan(small.kbd * 2 + 20);
  expect(large.nodes).toBeLessThan(small.nodes * 3 + 500);
});

test('inline: a color span in a table cell renders its color; the tags are hidden', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| a | b |\n|---|---|\n| one <span style="color:#00ff00">two</span> | x |\n');
  const cell = page.locator('.md-table td').first();
  await expect(cell).toHaveText('one two');
  await expect(cell.locator('span', { hasText: 'two' })).toHaveCSS('color', 'rgb(0, 255, 0)');
});
