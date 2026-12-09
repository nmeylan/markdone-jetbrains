import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { expect, idle, openHarness, readCorpus, test } from './fixtures';
import { frames, sent } from './helpers';

/*
 * L2 live preview: decoration classes on inactive lines and markers on the
 * active line, images (PROTOCOL.md "Images (M2)"), table widget and table actions
 * Ctrl/Cmd-click.
 */

const caret = (page: Page, pos: number) => page.evaluate((p) => window.__harness.edit({ kind: 'cursor', from: p }), pos);

/** Sends the default settings with the table cell popup off: a click on a cell opens the inline cell editor. */
async function inlineCellEditor(page: Page): Promise<void> {
  await page.evaluate(() => window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: false, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }));
  await frames(page, 3);
}

test('every §6.8 class on inactive lines; markers only on the active line', async ({ page, guard }) => {
  void guard;
  const text = readCorpus('styles/live-preview.md');
  // The whole file in the viewport.
  await page.setViewportSize({ width: 1280, height: 1600 });
  await openHarness(page, text);
  // Caret in the empty line after the front matter: every other line is inactive.
  await caret(page, text.indexOf('\n\n# Heading 1') + 1);
  await frames(page, 2);
  const classes = [
    '.md-h1',
    '.md-h2',
    '.md-h3',
    '.md-h4',
    '.md-h5',
    '.md-h6',
    '.md-strong',
    '.md-em',
    '.md-strike',
    '.md-code',
    '.md-link',
    '.md-quote',
    '.md-codeblock[data-lang="python"]',
    '.md-codeblock[data-lang=""]',
    '.md-hr',
    '.md-bullet',
    '.md-list-number',
    'input.md-task',
    '.md-table',
    'img.md-img',
    '.md-frontmatter',
    '.md-footnote',
    '.md-html-source',
  ];
  for (const cls of classes) expect(await page.locator(cls).count(), cls).toBeGreaterThan(0);
  // Only the front matter fences are markers (they stay visible: the block is source).
  expect(await page.locator('.md-marker').evaluateAll((els) => els.map((e) => e.textContent))).toEqual(['---', '---']);
  await expect(page.locator('.md-h1')).toHaveText('Heading 1');
  await expect(page.locator('.md-h6')).toHaveText('Heading 6');
  await expect(page.locator('.cm-line', { hasText: 'Text with' })).toHaveText(
    'Text with strong, em, strike, code, link, https://auto.example and https://bare.example.',
  );
  await expect(page.locator('.md-list-number')).toHaveText(['1.', '2.', '10)']);
  expect(await page.locator('input.md-task').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked))).toEqual([false, true]);
  // Each line with markers: its markers are visible when the caret is on it.
  for (const [needle, markers] of [
    ['# Heading 1', ['#']],
    ['###### Heading 6', ['######']],
    ['Text with', ['**', '**', '*', '*', '~~', '~~', '`', '`', '[', '](https://example.com)', '<', '>']],
    ['- bullet', ['-']],
    ['- [x] done', ['-', '[x]']],
    ['10) tenth', ['10)']],
    ['> > nested', ['>', '>']],
    ['```python', ['```', 'python']],
    ['Footnote reference', ['[^', ']']],
    ['![dot]', ['![', '](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==)']],
  ] as const) {
    await caret(page, text.indexOf(needle) + 1);
    // The front matter fences are always markers; any other marker is on the caret line.
    const line = page.locator('.cm-line:not(.md-frontmatter)').filter({ has: page.locator('.md-marker') });
    const got = await line.locator('.md-marker').evaluateAll((els) => els.map((e) => e.textContent));
    expect(got, needle).toEqual(markers);
  }
});

/** Sends the default settings with the two note settings given. */
async function noteSettings(page: Page, notesList: boolean, noteRanges: boolean): Promise<void> {
  await page.evaluate(
    ([list, ranges]) =>
      window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: list, noteRanges: ranges, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }),
    [notesList, noteRanges] as const,
  );
  await frames(page, 3);
}

test('note ranges: covered lines get the background; the prefix hides with ">" on inactive lines', async ({ page, guard }) => {
  void guard;
  const text = ['# Plan', '', '> rl+2 check these lines', 'alpha', 'beta', 'gamma', '', '> l1 about the title', '> second line'].join('\n');
  await openHarness(page, text);
  await caret(page, 0);
  await frames(page, 2);
  const lines = page.locator('.cm-content > .cm-line');
  for (let index = 0; index < 8; index++) {
    await expect(lines.nth(index), `line ${index + 1}`).toHaveClass(/md-note-range/);
    await expect(lines.nth(index)).toHaveCSS('background-color', 'rgb(255, 248, 197)');
  }
  await expect(lines.nth(8)).not.toHaveClass(/md-note-range/);
  await expect(lines.nth(2)).toHaveText('check these lines');
  await expect(lines.nth(7)).toHaveText('about the title');

  await caret(page, text.indexOf('check'));
  await frames(page, 2);
  await expect(lines.nth(2)).toHaveText('> rl+2 check these lines');

  await caret(page, 0);
  await noteSettings(page, true, false);
  await expect(page.locator('.md-note-range')).toHaveCount(0);
  await expect(lines.nth(2)).toHaveText('check these lines');
  await noteSettings(page, false, false);
  await expect(lines.nth(2)).toHaveText('rl+2 check these lines');
});

test('images: relative -> /file/ request, data: as is, remote placeholder without request until remote images are on', async ({ page, guard }) => {
  const png = readFileSync(fileURLToPath(new URL('./assets/logo.png', import.meta.url)));
  const text = readCorpus('styles/images.md');
  await openHarness(page, text);
  await caret(page, 0);
  await frames(page, 2);
  const logo = page.locator('img.md-img[alt="logo"]');
  await expect(logo).toHaveAttribute('src', 'https://markdone.local/file/d1/.%2Flogo.png');
  await expect(logo).toHaveAttribute('loading', 'lazy');
  await expect(logo).toHaveAttribute('decoding', 'async');
  await expect.poll(() => logo.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(16);
  await expect(page.locator('img.md-img[alt="up"]')).toHaveAttribute('src', 'https://markdone.local/file/d1/..%2Fshared%2Fup.png');
  await expect(page.locator('img.md-img[alt="spaces"]')).toHaveAttribute('src', 'https://markdone.local/file/d1/my%20image.png');
  await expect(page.locator('img.md-img[alt="dot"]')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(page.locator('img.md-img[alt="badge"]')).toHaveAttribute('src', 'https://markdone.local/file/d1/badge.svg');
  // Remote and unsupported sources: the URL as text, no request.
  await expect(page.locator('.md-img-placeholder')).toHaveText(['https://img.example/remote.png', 'file:///etc/passwd', 'javascript:alert(1)']);
  await expect.poll(() => guard.fileRequests.slice().sort()).toEqual(['d1/.%2Flogo.png', 'd1/..%2Fshared%2Fup.png', 'd1/badge.svg', 'd1/img%2Fsub%20dir%2Fpic.png', 'd1/my%20image.png']);
  // Remote images on: an <img> with the remote URL. The page CSP (img-src https://markdone.local/
  // data:) blocks it: remote images need a CSP change on the IDE side.
  let remote = 0;
  await page.route('https://img.example/**', (route) => {
    remote++;
    return route.fulfill({ status: 200, headers: { 'Content-Type': 'image/png' }, body: png });
  });
  guard.expectedViolations.push('img-src https://img.example/remote.png');
  await page.evaluate(() => window.__harness.send({ type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }));
  await expect(page.locator('img.md-img[alt="remote"]')).toHaveAttribute('src', 'https://img.example/remote.png');
  await expect(page.locator('.md-img-placeholder')).toHaveText(['file:///etc/passwd', 'javascript:alert(1)']);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations))
    .toContain('img-src https://img.example/remote.png');
  expect(remote).toBe(0);
  // Off again: placeholder.
  await page.evaluate(() => window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }));
  await expect(page.locator('.md-img-placeholder').first()).toHaveText('https://img.example/remote.png');
  expect(await page.evaluate(() => window.markdone?.__debug.docChanges('d1'))).toBe(0);
});

const TABLE_DOC = 'Intro\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n| 3 | `x\\|y` |\n\nEnd\n';
const T_FROM = TABLE_DOC.indexOf('| A');
const T_TO = TABLE_DOC.indexOf('\n\nEnd');

test('table widget: rendered with alignment; hover buttons send tableAction; caret inside shows the source', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  const wrap = page.locator('.md-table-wrap');
  await expect(page.locator('.md-table th')).toHaveText(['A', 'B']);
  await expect(page.locator('.md-table td')).toHaveText(['1', '2', '3', 'x|y']);
  await expect(page.locator('.md-table td').nth(1)).toHaveCSS('text-align', 'right');
  await expect(page.locator('.md-table th').first()).toHaveCSS('text-align', 'left');
  await expect(page.locator('.md-table .md-code')).toHaveText('x|y');
  // Buttons appear on hover only.
  const btn = (kind: string, index: number) => page.locator(`.md-table-btn[data-kind="${kind}"][data-index="${index}"]`);
  await expect(btn('addRow', 1)).toBeHidden();
  const expected: [string, number, string, number, number][] = [
    ['addRow', 1, 'insertRowAbove', 1, 0],
    ['addRow', 2, 'insertRowAbove', 2, 0],
    ['addRow', 3, 'insertRowBelow', 2, 0],
    ['addColumn', 0, 'insertColumnLeft', 0, 0],
    ['addColumn', 1, 'insertColumnLeft', 0, 1],
    ['addColumn', 2, 'insertColumnRight', 0, 1],
    ['removeRow', 2, 'removeRow', 2, 0],
    ['removeColumn', 0, 'removeColumn', 0, 0],
    ['sort', 1, 'sortToggle', 0, 1],
  ];
  for (const [kind, index] of expected) {
    await wrap.hover();
    await btn(kind, index).click();
  }
  await frames(page, 2);
  expect(await sent(page, 'command')).toEqual(
    expected.map(([, , action, row, column]) => ({ type: 'command', docId: 'd1', name: 'tableAction', action, from: T_FROM, to: T_TO, row, column })),
  );
  // No button above the header row, no remove for the header row.
  await expect(btn('addRow', 0)).toHaveCount(0);
  await expect(btn('removeRow', 0)).toHaveCount(0);
  // The buttons do not move the caret and change nothing.
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[0, 0]]);
  expect(await page.evaluate(() => window.markdone?.__debug.docChanges('d1'))).toBe(0);
  // A click on a cell: the cell editor opens in it, caret at the cell source, the table stays rendered.
  await page.locator('.md-table td', { hasText: '2' }).click();
  await expect(page.locator('.md-table td .md-table-cell-editor')).toHaveValue('2');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[TABLE_DOC.indexOf('2 |'), TABLE_DOC.indexOf('2 |')]]);
  await expect(page.locator('.md-table')).toHaveCount(1);
  await expect(page.locator('.md-table-src')).toHaveCount(0);
  // Read-only: no buttons.
  await page.evaluate(() => window.markdone?.receive({ type: 'writable', docId: 'd1', writable: false }));
  await wrap.hover();
  await expect(btn('addRow', 1)).toBeHidden();
});

/** A point in the left part of a header cell: the sort button is at its right edge. */
async function headerPoint(page: Page, text: string): Promise<{ x: number; y: number }> {
  const box = await page.locator('.md-table th', { hasText: text }).boundingBox();
  if (!box) throw new Error('no header');
  return { x: box.x + 10, y: box.y + box.height / 2 };
}

test('table header drag: a drop on another header sends moveColumn; a press without movement is a click', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  const a = await headerPoint(page, 'A');
  const b = await headerPoint(page, 'B');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  // Feedback: column A fades, a line after column B shows where A goes, grabbing cursor.
  await expect(page.locator('.md-table .md-table-dragged')).toHaveText(['A', '1', '3']);
  await expect(page.locator('.md-table .md-table-drop-after')).toHaveCount(3);
  await expect(page.locator('.md-table th.md-table-drop-after')).toHaveText('B');
  expect(await page.locator('.md-table th', { hasText: 'B' }).evaluate((e) => getComputedStyle(e).cursor)).toBe('grabbing');
  await page.mouse.up();
  await frames(page, 2);
  await expect(page.locator('.md-table-dragged, .md-table-drop-before, .md-table-drop-after, .md-table-dragging')).toHaveCount(0);
  expect(await sent(page, 'command')).toEqual([
    { type: 'command', docId: 'd1', name: 'tableAction', action: 'moveColumn', from: T_FROM, to: T_TO, row: 0, column: 0, target: 1 },
  ]);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[0, 0]]);
  expect(await page.evaluate(() => window.markdone?.__debug.docChanges('d1'))).toBe(0);
  // Press and release without movement: the cell editor opens in the header cell.
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator('.md-table th .md-table-cell-editor')).toHaveValue('A');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[TABLE_DOC.indexOf('A |'), TABLE_DOC.indexOf('A |')]]);
  await expect(page.locator('.md-table')).toHaveCount(1);
});

/** The first line of the page document that starts with `prefix`, or null. */
function lineOf(page: Page, prefix: string, docId = 'd1'): Promise<string | null> {
  return page.evaluate(([d, p]) => (window.__harness.docText(d) ?? '').split('\n').find((l) => l.startsWith(p)) ?? null, [docId, prefix] as const);
}

test('cell editor: typing changes only the cell, pipes are escaped, a closing pipe is never escaped; the table stays rendered', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: '2' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await page.keyboard.type('x y|');
  await expect(field).toHaveValue('2x y\\|');
  expect(await lineOf(page, '| 1')).toBe('| 1 | 2x y\\| |');
  await expect(page.locator('.md-table')).toHaveCount(1);
  await expect(page.locator('.md-table-src')).toHaveCount(0);
  // Compact cells: a trailing backslash gets a space before the pipe.
  await page.evaluate(() => window.__harness.load('d2', 'Intro\n\n|a|b|\n|-|-|\n|c|d|\n'));
  const a = await headerPoint(page, 'a');
  await page.mouse.click(a.x, a.y);
  await expect(field).toBeFocused();
  await page.keyboard.type('\\');
  await expect(field).toHaveValue('a\\');
  expect(await lineOf(page, '|a', 'd2')).toBe('|a\\ |b|');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d2'))).toBe('Intro\n\n|a\\ |b|\n|-|-|\n|c|d|\n');
});

test('cell editor: a typed delimiter wraps the selected text, which stays selected', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| foo bar | x |\n');
  await inlineCellEditor(page);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: 'foo bar' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(4, 7));
  await page.keyboard.type('*');
  await expect(field).toHaveValue('foo *bar*');
  expect(await field.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([5, 8]);
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('Intro\n\n| A | B |\n|---|---|\n| foo *bar* | x |\n');
});

test('cell editor: the format palette shows inline buttons only; Bold wraps the selected text, which stays selected', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| a word | x |\n');
  await inlineCellEditor(page);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: 'a word' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  for (let index = 0; index < 4; index++) await page.keyboard.press('Shift+ArrowLeft');
  const palette = page.locator('.md-cell-format-palette');
  await expect(palette).toBeVisible();
  await expect(palette.locator('.md-format-button[title="Header"], .md-format-button[title="Bullet list"], .md-format-button[title="Numbered list"], .md-format-button[title="Task list"]')).toHaveCount(0);
  await palette.locator('.md-format-button[title="Bold"]').click();
  await expect(field).toHaveValue('a **word**');
  await expect(field).toBeFocused();
  expect(await field.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([4, 8]);
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('Intro\n\n| A | B |\n|---|---|\n| a **word** | x |\n');
});

test('cell editor: a dead-key delimiter wraps the selected text, which stays selected', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| foo bar | x |\n');
  await inlineCellEditor(page);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: 'foo bar' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(4, 7));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Dead', code: 'Equal' });
  await cdp.send('Input.imeSetComposition', { text: '~', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '~' });
  await expect(field).toHaveValue('foo ~bar~');
  expect(await field.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([5, 8]);
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('Intro\n\n| A | B |\n|---|---|\n| foo ~bar~ | x |\n');
});

test('cell editor: opens over the cell without a layout change; a pasted line break becomes a space', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| one<br>two | x |\n| y | z |\n');
  await inlineCellEditor(page);
  await caret(page, 0);
  const cell = page.locator('.md-table td', { hasText: 'one' });
  const table = page.locator('.md-table');
  const cellBefore = await cell.boundingBox();
  const tableBefore = await table.boundingBox();
  await cell.click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  expect(await cell.boundingBox()).toEqual(cellBefore);
  expect(await table.boundingBox()).toEqual(tableBefore);
  // The field covers the cell inside its borders.
  const fieldBox = await field.boundingBox();
  expect(Math.abs((fieldBox?.width ?? 0) - (cellBefore?.width ?? 0))).toBeLessThanOrEqual(2);
  expect(Math.abs((fieldBox?.height ?? 0) - (cellBefore?.height ?? 0))).toBeLessThanOrEqual(2);
  await page.keyboard.insertText('a\nb');
  await expect(field).toHaveValue('one<br>twoa b');
  expect(await lineOf(page, '| one')).toBe('| one<br>twoa b | x |');
});

test('cell editor: Mod-Z goes to the IDE; an IDE change of the cell shows in the field', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await page.evaluate(() => (window.__harness.options.autoUndo = false));
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: '2' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await page.keyboard.type('xy');
  await page.evaluate(() => window.__harness.settled());
  await page.keyboard.press('ControlOrMeta+z');
  await frames(page, 2);
  expect((await sent(page, 'command')).map((c) => c['name'])).toEqual(['undo']);
  expect(await lineOf(page, '| 1')).toBe('| 1 | 2xy |');
  await expect(field).toHaveValue('2xy');
  // The IDE runs the undo: its `change` rewrites the cell, the field follows.
  await page.evaluate(() => window.__harness.undo('d1'));
  const undone = await lineOf(page, '| 1');
  expect(undone).not.toBe('| 1 | 2xy |');
  await expect(field).toHaveValue((undone ?? '').slice('| 1 | '.length, -' |'.length));
  await expect(field).toBeFocused();
  // The IDE inserts a row above: the field moves with its cell, typing still edits it.
  await page.evaluate((at) => window.__harness.external('d1', [{ from: at, to: at, insert: '| 7 | 8 |\n' }]), TABLE_DOC.indexOf('| 1'));
  await expect(page.locator('.md-table td[data-row="2"] .md-table-cell-editor')).toHaveCount(1);
  await page.keyboard.type('q');
  expect(await lineOf(page, '| 1')).toBe(`${(undone ?? '').slice(0, -' |'.length)}q |`);
  expect(await lineOf(page, '| 7')).toBe('| 7 | 8 |');
});

test('cell editor: Escape closes it with the caret out of the table; "Edit source" shows the source', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: '2' }).click();
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[T_TO + 1, T_TO + 1]]);
  // A press in the page margin (a narrow content column), outside the editor content, also closes it.
  await page.locator('.cm-content').evaluate((content) => (content.style.maxWidth = '600px'));
  await page.locator('.md-table td', { hasText: '2' }).click();
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  await page.mouse.click(1000, 40);
  expect(await page.evaluate(() => document.elementFromPoint(1000, 40)?.closest('.cm-content'))).toBeNull();
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  await expect(page.locator('.md-table')).toHaveCount(1);
  // A table that ends the document: the caret goes to the end of the line above it.
  const last = 'Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |';
  await page.evaluate((t) => window.__harness.load('d2', t), last);
  await page.locator('.md-table td', { hasText: '2' }).click();
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([['Intro\n'.length, 'Intro\n'.length]]);
  await page.locator('.md-table-wrap').hover();
  await page.locator('.md-table-source').click();
  await expect(page.locator('.md-table')).toHaveCount(0);
  await expect(page.locator('.md-table-src')).toHaveCount(3);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[last.indexOf('| A'), last.indexOf('| A')]]);
});

test('cell editor: Tab, Shift+Tab, Enter and arrows move it between cells; Tab on the last cell closes it', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  const a = await headerPoint(page, 'A');
  await page.mouse.click(a.x, a.y);
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toHaveValue('A');
  const steps: [string, string][] = [['Tab', 'B'], ['Tab', '1'], ['Enter', '3'], ['ArrowUp', '1'], ['Shift+Tab', 'B']];
  for (const [key, value] of steps) {
    await page.keyboard.press(key);
    await expect(field).toHaveValue(value);
    await expect(field).toBeFocused();
  }
  await expect(field).toHaveCount(1);
  // Down twice to the last cell, then Tab: the field closes, the table stays rendered.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(field).toHaveValue('`x\\|y`');
  await page.keyboard.press('Tab');
  await expect(field).toHaveCount(0);
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[T_TO + 1, T_TO + 1]]);
  expect(await page.evaluate(() => window.markdone?.__debug.docChanges('d1'))).toBe(0);
});

const POPUP_DOC = 'Intro\n\n| A | B |\n|---|---|\n| a<br>b | 2 |\n';

test('cell popup: a click opens it below the cell, as wide as the cell, resizable; Enter types a line break; OK writes it and text once, the column grows', async ({ page, guard }) => {
  void guard;
  await openHarness(page, POPUP_DOC);
  await caret(page, 0);
  await page.evaluate(() => window.__harness.settled());
  const [before = 0] = await columnWidths(page, 0);
  const cell = page.locator('.md-table td[data-col="0"]');
  await cell.click();
  const popup = page.locator('.md-cell-popup');
  const field = popup.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('a\nb');
  await expect(popup).toHaveCSS('opacity', '1');
  await expect(field).toHaveCSS('resize', 'both');
  const cellBox = await cell.boundingBox();
  const popupBox = await popup.boundingBox();
  expect(popupBox?.y ?? 0).toBeGreaterThanOrEqual((cellBox?.y ?? 0) + (cellBox?.height ?? 0) - 1);
  // As wide as the cell, not narrower than the field's minimum width.
  expect(popupBox?.width ?? 0).toBeCloseTo(Math.max(cellBox?.width ?? 0, 130), 0);
  await page.keyboard.press('Enter');
  const text = `${'word '.repeat(10)}c|d${'z'.repeat(7)}`;
  await page.keyboard.type(text);
  await page.evaluate(() => window.__harness.settled());
  expect(await sent(page, 'patch')).toEqual([]);
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe(POPUP_DOC);
  await popup.getByRole('button', { name: 'OK' }).click();
  await expect(popup).toBeHidden();
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect(page.locator('.md-table')).toHaveCount(1);
  await page.evaluate(() => window.__harness.settled());
  expect(await sent(page, 'patch')).toHaveLength(1);
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe(POPUP_DOC.replace('a<br>b', `a<br>b<br>${text.replace('|', '\\|')}`));
  const [after = 0] = await columnWidths(page, 0);
  expect(after).toBeGreaterThan(before);
});

test('cell popup: Escape and a click outside discard its text; scroll and blur keep it; Mod-Z and the IDE undo undo its text; OK saves', async ({ page, guard }) => {
  void guard;
  const doc = `${POPUP_DOC}${'line\n'.repeat(100)}`;
  await openHarness(page, doc);
  await page.evaluate(() => (window.__harness.options.autoUndo = false));
  await caret(page, 0);
  const popup = page.locator('.md-cell-popup');
  const field = popup.locator('.md-table-cell-editor');
  const cell = page.locator('.md-table td', { hasText: '2' });
  await cell.click();
  await expect(field).toBeFocused();
  await page.keyboard.type('q');
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  // A click on another cell: the popup closes and that click opens no editor.
  await cell.click();
  await expect(field).toBeFocused();
  await page.keyboard.type('q');
  await page.locator('.md-table th', { hasText: 'A' }).click();
  await expect(popup).toBeHidden();
  await expect(page.locator('.md-table .md-table-cell-editor')).toHaveCount(0);
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe(doc);
  // Scroll and focus loss keep the popup and its text.
  await cell.click();
  await expect(field).toBeFocused();
  await page.keyboard.type('q');
  await page.locator('.cm-scroller').evaluate((scroller) => (scroller.scrollTop = 20));
  await field.evaluate((element: HTMLTextAreaElement) => element.blur());
  await frames(page, 2);
  await expect(popup).toBeVisible();
  await expect(field).toHaveValue('2q');
  await field.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('2');
  await page.keyboard.type('r');
  await page.evaluate(() => window.__harness.send({ type: 'editorAction', docId: 'd1', action: '$Undo' }));
  await expect(field).toHaveValue('2');
  expect(await sent(page, 'command')).toEqual([]);
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe(doc);
  await page.keyboard.type('w');
  await popup.getByRole('button', { name: 'OK' }).click();
  await expect(popup).toBeHidden();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe(doc.replace('| 2 |', '| 2w |'));
});

test('cell popup: OK with no typing writes nothing; an IDE change of the cell while it is open stays', async ({ page, guard }) => {
  void guard;
  const doc = 'Intro\n\n| A | B |\n|---|---|\n| a<br/>b | x |\n';
  await openHarness(page, doc);
  await caret(page, 0);
  const popup = page.locator('.md-cell-popup');
  const field = popup.locator('.md-table-cell-editor');
  await page.locator('.md-table td[data-col="0"]').click();
  await expect(field).toHaveValue('a\nb');
  await popup.getByRole('button', { name: 'OK' }).click();
  await expect(popup).toBeHidden();
  await page.locator('.md-table td', { hasText: 'x' }).click();
  await expect(field).toBeFocused();
  await page.keyboard.type('q');
  const at = doc.indexOf('x |');
  await page.evaluate((pos) => window.__harness.external('d1', [{ from: pos, to: pos + 1, insert: 'z' }]), at);
  await popup.getByRole('button', { name: 'OK' }).click();
  await expect(popup).toBeHidden();
  await page.evaluate(() => window.__harness.settled());
  expect(await sent(page, 'patch')).toEqual([]);
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe(doc.replace('x |', 'z |'));
});

test('cell popup: Bold on the cell palette changes its text only; Mod-Z undoes it; OK writes the cell', async ({ page, guard }) => {
  void guard;
  const doc = 'Intro\n\n| A | B |\n|---|---|\n| abc | x |\n';
  await openHarness(page, doc);
  await caret(page, 0);
  const popup = page.locator('.md-cell-popup');
  const field = popup.locator('.md-table-cell-editor');
  await page.locator('.md-table td', { hasText: 'abc' }).click();
  await expect(field).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  const palette = page.locator('.md-cell-format-palette');
  await palette.locator('.md-format-button[title="Bold"]').click();
  await expect(field).toHaveValue('a**b**c');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('abc');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(field).toHaveValue('a**b**c');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe(doc);
  await popup.getByRole('button', { name: 'OK' }).click();
  await expect(popup).toBeHidden();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe(doc.replace('abc', 'a**b**c'));
});

test('table widget: a cell with one character is at least 100px wide', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nEnd\n');
  await caret(page, 0);
  const widths = await page.locator('.md-table th, .md-table td').evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  expect(widths).toHaveLength(4);
  for (const width of widths) {
    expect(width).toBeGreaterThanOrEqual(100);
    expect(width).toBeLessThan(105);
  }
});

/** Drags the resize handle of header cell `column` by `dx` px. */
async function dragResize(page: Page, column: number, dx: number): Promise<void> {
  const box = await page.locator(`.md-table-resize[data-col="${column}"]`).boundingBox();
  if (!box) throw new Error('no resize handle');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

/** Widths of the cells of `column`, header first. */
function columnWidths(page: Page, column: number): Promise<number[]> {
  return page.locator(`.md-table th[data-col="${column}"], .md-table td[data-col="${column}"]`).evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
}

test('column resize: a drag on the header border sets the width in the page only; it stays across cell edits and follows the column once the host moved it', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await inlineCellEditor(page);
  await caret(page, 0);
  const [start = 0] = await columnWidths(page, 0);
  // The handle under the pointer highlights the right border of its column.
  await page.locator('.md-table-resize[data-col="0"]').hover();
  await expect(page.locator('.md-table .md-table-resize-column')).toHaveText(['A', '1', '3']);
  await dragResize(page, 0, 150);
  await frames(page, 2);
  const dragged = await columnWidths(page, 0);
  expect(dragged).toHaveLength(3);
  for (const width of dragged) expect(Math.abs(width - (start + 150))).toBeLessThanOrEqual(2);
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  await expect(page.locator('.md-table-dragged')).toHaveCount(0);
  expect(await sent(page, 'command')).toEqual([]);
  expect(await page.evaluate(() => window.markdone?.__debug.docChanges('d1'))).toBe(0);
  // Typing in a cell of the column updates the widget: the width stays.
  await page.locator('.md-table td', { hasText: '1' }).click();
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  await page.keyboard.type('z');
  expect(await lineOf(page, '| 1')).toBe('| 1z | 2 |');
  expect(await columnWidths(page, 0)).toEqual(dragged);
  await page.keyboard.press('Escape');
  // A moves onto B; the host sends the moved table: the width is on A, now the second column.
  const a = await headerPoint(page, 'A');
  const b = await headerPoint(page, 'B');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  await frames(page, 2);
  expect((await sent(page, 'command')).map((c) => c['action'])).toEqual(['moveColumn']);
  // A host change that does not move the column: the width stays on A, the first column.
  await page.evaluate(() => window.__harness.external('d1', [{ from: 0, to: 0, insert: 'X' }]));
  await expect(page.locator('.md-table th')).toHaveText(['A', 'B']);
  expect(await columnWidths(page, 0)).toEqual(dragged);
  const moved = '| B | A |\n|--:|:--|\n| 2 | 1z |\n| `x\\|y` | 3 |';
  await page.evaluate(([from, to, insert]) => window.__harness.external('d1', [{ from, to, insert }]), [T_FROM + 1, T_TO + 2, moved] as const);
  await expect(page.locator('.md-table th')).toHaveText(['B', 'A']);
  for (const width of await columnWidths(page, 1)) expect(Math.abs(width - (start + 150))).toBeLessThanOrEqual(2);
  for (const width of await columnWidths(page, 0)) expect(width).toBeLessThan(start + 50);
  // A moves back onto B, the host changes a cell instead: the move is dropped, a later moved table keeps the widths where they are.
  const a2 = await headerPoint(page, 'A');
  const b2 = await headerPoint(page, 'B');
  await page.mouse.move(a2.x, a2.y);
  await page.mouse.down();
  await page.mouse.move(b2.x, b2.y, { steps: 5 });
  await page.mouse.up();
  await frames(page, 2);
  expect((await sent(page, 'command')).map((c) => c['action'])).toEqual(['moveColumn', 'moveColumn']);
  const cell = T_FROM + 1 + moved.indexOf('| 2') + 2;
  await page.evaluate((at) => window.__harness.external('d1', [{ from: at, to: at, insert: '2' }]), cell);
  await expect(page.locator('.md-table td').first()).toHaveText('22');
  const back = '| A | B |\n|:--|--:|\n| 1z | 22 |\n| 3 | `x\\|y` |';
  await page.evaluate(([from, to, insert]) => window.__harness.external('d1', [{ from, to, insert }]), [T_FROM + 1, T_FROM + 2 + moved.length, back] as const);
  await expect(page.locator('.md-table th')).toHaveText(['A', 'B']);
  for (const width of await columnWidths(page, 1)) expect(Math.abs(width - (start + 150))).toBeLessThanOrEqual(2);
  for (const width of await columnWidths(page, 0)) expect(width).toBeLessThan(start + 50);
});

test('column resize: a column can be narrower than the cell minimum width; a reload restores the default width', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nEnd\n');
  await caret(page, 0);
  await dragResize(page, 0, -50);
  await frames(page, 2);
  const narrow = await columnWidths(page, 0);
  expect(narrow).toHaveLength(2);
  for (const width of narrow) expect(width).toBeLessThan(100);
  const before = (await sent(page, 'opened')).length;
  await page.evaluate(() => window.__harness.send({ type: 'reload', docId: 'd1' }));
  await page.waitForFunction((n) => window.__harness.log().filter((e) => e.msg.type === 'opened').length > n, before);
  await expect(page.locator('.md-table-resized')).toHaveCount(0);
  for (const width of await columnWidths(page, 0)) expect(width).toBeGreaterThanOrEqual(100);
});

test('table widget: a wide table scrolls inside its wrap, the content keeps the editor width', async ({ page, guard }) => {
  void guard;
  await page.setViewportSize({ width: 700, height: 600 });
  const header = '|' + ' A |'.repeat(12);
  const separator = '|' + '---|'.repeat(12);
  const row = '|' + ' 1 |'.repeat(12);
  const table = `${header}\n${separator}\n${row}`;
  await openHarness(page, `Intro\n\n${table}\n\n- item\n  ${table.replace(/\n/g, '\n  ')}\n\nEnd\n`);
  await caret(page, 0);
  await expect(page.locator('.md-table-wrap')).toHaveCount(2);
  const contentWidth = await page.locator('.cm-content').evaluate((content) => content.getBoundingClientRect().width);
  expect(contentWidth).toBeLessThanOrEqual(700);
  const overflows = await page.locator('.md-table-wrap').evaluateAll((wraps) => wraps.map((wrap) => wrap.scrollWidth > wrap.clientWidth));
  expect(overflows).toEqual([true, true]);
});

test('table in a list item or a quote: the items and quote lines after the table are decorated', async ({ page, guard }) => {
  void guard;
  const table = '| Item | Reference |\n|---|---|\n| one | `lib/a.rs:1-10` |\n| two | `lib/b.rs:2-20` |';
  const text = `# T\n\n- **Before**: a\n- **Table**:\n  ${table.replace(/\n/g, '\n  ')}\n\n- **After**: b\n\n> **Quote**\n> ${table.replace(/\n/g, '\n> ')}\n>\n> **Quote after**\n\nEnd\n`;
  await openHarness(page, text);
  await caret(page, text.length);
  // Two tables, so the block widgets split the visible ranges inside the list and the quote.
  await expect(page.locator('.md-table')).toHaveCount(2);
  await expect(page.locator('.md-bullet')).toHaveCount(3);
  await expect(page.locator('.md-strong')).toHaveText(['Before', 'Table', 'After', 'Quote', 'Quote after']);
  await expect(page.locator('.cm-line.md-quote', { hasText: 'Quote after' })).toHaveCount(1);
});

test('wheel scroll over headings, code, lists and tables: each step moves the content up by the step', async ({ page, guard }) => {
  void guard;
  await page.setViewportSize({ width: 1000, height: 800 });
  const sentence = 'A [link](https://example.com) with `code` and **bold** text that wraps over the editor width. ';
  const sections: string[] = [];
  for (let section = 0; section < 30; section++) {
    const rows: string[] = [];
    for (let row = 0; row < 8; row++) rows.push(`| ${section}.${row} | ${sentence.repeat(3)} |`);
    sections.push(`## Section ${section}\n\n${sentence.repeat(4)}\n\n- one ${sentence}\n- two\n\n\`\`\`java\nclass A${section} {\n  int value = ${section};\n}\n\`\`\`\n\n| Key | Text |\n|---|---|\n${rows.join('\n')}\n`);
  }
  await openHarness(page, sections.join('\n'));
  await idle(page);
  const scroller = page.locator('.cm-scroller');
  const box = await scroller.boundingBox();
  if (!box) throw new Error('no scroller');
  await page.mouse.move(box.x + box.width / 2, box.y + 50);
  const wrongSteps: string[] = [];
  for (let step = 0; step < 300; step++) {
    // The element in the middle of the editor is still drawn after one step.
    const middle = await page.evaluateHandle(([x, y]) => document.elementFromPoint(x, y)?.closest('.cm-line, .md-table-wrap') ?? null, [box.x + box.width / 2, box.y + box.height / 2] as const);
    const before = await middle.evaluate((element) => element?.getBoundingClientRect().top ?? 0);
    await page.mouse.wheel(0, 100);
    await frames(page, 3);
    const after = await middle.evaluate((element) => element?.getBoundingClientRect().top ?? 0);
    const atEnd = await scroller.evaluate((element) => element.scrollTop >= element.scrollHeight - element.clientHeight - 1);
    if (atEnd) break;
    if (Math.abs(before - after - 100) > 5) wrongSteps.push(`step ${step}: content moved ${before - after}px`);
  }
  expect(wrongSteps).toEqual([]);
});

test('right-click in a table: contextMenu carries table {from, to, row, column} (widget and source)', async ({ page, guard }) => {
  void guard;
  await openHarness(page, TABLE_DOC);
  await caret(page, 0);
  await page.locator('.md-table td', { hasText: '3' }).click({ button: 'right' });
  await page.locator('.md-table th', { hasText: 'B' }).click({ button: 'right' });
  await page.locator('.cm-line', { hasText: 'Intro' }).click({ button: 'right' });
  // Caret inside: the source; right-click on "2".
  await caret(page, TABLE_DOC.indexOf('| 1'));
  await expect(page.locator('.md-table')).toHaveCount(0);
  const two = page.locator('.md-table-src', { hasText: '| 1 | 2 |' });
  const box = await two.boundingBox();
  if (!box) throw new Error('no line');
  // x of the "2": measured from the text.
  const x = await two.evaluate((line) => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? '').indexOf('2');
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + 1);
      const rect = r.getBoundingClientRect();
      return rect.x + rect.width / 2;
    }
    return 0;
  });
  await page.mouse.click(x, box.y + box.height / 2, { button: 'right' });
  await frames(page, 2);
  const menus = (await sent(page, 'command')).map((c) => c['table'] ?? null);
  expect(menus).toEqual([
    { from: T_FROM, to: T_TO, row: 2, column: 0 },
    { from: T_FROM, to: T_TO, row: 0, column: 1 },
    null,
    { from: T_FROM, to: T_TO, row: 1, column: 1 },
  ]);
});

test('Ctrl/Cmd-click: link -> link; text -> gotoSource {pos}; table cell -> its source position', async ({ page, guard }) => {
  void guard;
  const text = 'caret\n\nSome plain words and a [link](https://example.com/x).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n';
  await openHarness(page, text);
  await caret(page, 0);
  await page.locator('.md-link', { hasText: 'link' }).click({ modifiers: ['ControlOrMeta'] });
  const plain = page.locator('.cm-line', { hasText: 'Some plain' });
  const box = await plain.boundingBox();
  if (!box) throw new Error('no line');
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await page.locator('.md-table td', { hasText: '2' }).click({ modifiers: ['ControlOrMeta'] });
  await frames(page, 2);
  expect(await sent(page, 'link')).toEqual([{ type: 'link', docId: 'd1', href: 'https://example.com/x', kind: 'external' }]);
  const lineStart = text.indexOf('Some plain');
  const commands = await sent(page, 'command');
  expect(commands).toHaveLength(2);
  expect(commands[0]).toMatchObject({ type: 'command', docId: 'd1', name: 'gotoSource' });
  expect(Math.abs((commands[0]?.['pos'] as number) - lineStart)).toBeLessThanOrEqual(1);
  expect(commands[1]).toEqual({ type: 'command', docId: 'd1', name: 'gotoSource', pos: text.indexOf('2 |') });
  // Ctrl-click changes nothing in the page (no extra cursor, no edit).
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[0, 0]]);
});

test('Alt-click adds a cursor (A16); a plain click replaces the selection', async ({ page, guard }) => {
  void guard;
  const text = 'alpha beta gamma\n\ndelta epsilon zeta\n';
  await openHarness(page, text);
  const line = (t: string) => page.locator('.cm-line', { hasText: t });
  await line('alpha').click({ position: { x: 2, y: 5 } });
  await line('delta').click({ position: { x: 2, y: 5 }, modifiers: ['Alt'] });
  await frames(page, 2);
  const two = await page.evaluate(() => window.__harness.selection());
  expect(two).toHaveLength(2);
  expect(two.map((r) => r[0] ?? -1).sort((a, b) => a - b)).toEqual([0, text.indexOf('delta')]);
  expect(await sent(page, 'command')).toEqual([]);
  await line('alpha').click({ position: { x: 2, y: 5 } });
  await frames(page, 2);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[0, 0]]);
});

test('path code: styled and clickable only after the IDE says the file exists, also in a table cell', async ({ page, guard }) => {
  void guard;
  await openHarness(page, 'Text `src/A.kt` and `src/B.kt`\n\n| File |\n|---|\n| `src/A.kt` |\n\nEnd\n');
  await caret(page, 'Text `src/A.kt` and `src/B.kt`\n\n| File |\n|---|\n| `src/A.kt` |\n\nEnd\n'.length - 1);
  await expect.poll(async () => (await sent(page, 'command')).map((m) => m['name'])).toContain('pathsExist');
  const asked = (await sent(page, 'command')).filter((m) => m['name'] === 'pathsExist');
  expect(asked).toEqual([{ type: 'command', docId: 'd1', name: 'pathsExist', paths: ['src/A.kt', 'src/B.kt'] }]);
  // No cue before the answer.
  await expect(page.locator('.md-path')).toHaveCount(0);
  await page.evaluate(() => window.markdone?.receive({ type: 'paths', docId: 'd1', exist: ['src/A.kt'], missing: ['src/B.kt'] }));
  await expect(page.locator('.md-path')).toHaveCount(2);
  await expect(page.locator('.md-path').first()).toHaveText('src/A.kt');
  await expect(page.locator('.md-table .md-path')).toHaveText('src/A.kt');
  // Ctrl/Cmd-click opens the file (text and table cell); a missing file keeps the plain code style.
  await page.locator('.md-path').first().click({ modifiers: ['ControlOrMeta'] });
  await page.locator('.md-table .md-path').click({ modifiers: ['ControlOrMeta'] });
  await frames(page, 2);
  expect(await sent(page, 'link')).toEqual([
    { type: 'link', docId: 'd1', href: 'src/A.kt', kind: 'path' },
    { type: 'link', docId: 'd1', href: 'src/A.kt', kind: 'path' },
  ]);
});

test('commit code: styled and clickable only after the IDE says the commit exists, also in a table cell', async ({ page, guard }) => {
  void guard;
  const text = 'Text `a1b2c3d` and `ffeeddc`\n\n| Commit |\n|---|\n| `a1b2c3d` |\n\nEnd\n';
  await openHarness(page, text);
  await caret(page, text.length - 1);
  await expect.poll(async () => (await sent(page, 'command')).map((m) => m['name'])).toContain('commitsExist');
  await expect(page.locator('.md-commit')).toHaveCount(0);
  await page.evaluate(() => window.markdone?.receive({ type: 'commits', docId: 'd1', exist: ['a1b2c3d'], missing: ['ffeeddc'] }));
  // A missing commit keeps the plain code style.
  await expect(page.locator('.md-commit')).toHaveCount(2);
  await expect(page.locator('.md-commit').first()).toHaveText('a1b2c3d');
  await expect(page.locator('.md-table .md-commit')).toHaveText('a1b2c3d');
  await page.locator('.md-commit').first().click({ modifiers: ['ControlOrMeta'] });
  await page.locator('.md-table .md-commit').click({ modifiers: ['ControlOrMeta'] });
  await frames(page, 2);
  expect(await sent(page, 'link')).toEqual([
    { type: 'link', docId: 'd1', href: 'a1b2c3d', kind: 'commit' },
    { type: 'link', docId: 'd1', href: 'a1b2c3d', kind: 'commit' },
  ]);
});
