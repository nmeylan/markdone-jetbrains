import { expect, gotoHarness, test } from './fixtures';
import { focusReports, frames, sent } from './helpers';

/* L2 edit start (protocol 2.5): `doubleClickEdit` and `vim`. */

const SETTINGS = { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] } as const;

async function settings(page: import('@playwright/test').Page, s: { doubleClickEdit?: boolean; formatPalette?: boolean; tableCellPopup?: boolean; vim?: boolean; html?: boolean; vimrc?: { mode: string; remap: boolean; lhs: string; rhs: string }[] }) {
  await page.evaluate((m) => window.__harness.send(m), { ...SETTINGS, ...s });
  await frames(page, 3);
}

/** 'false' while the page waits for a double-click (or the document is read-only for the IDE). */
const editable = async (page: import('@playwright/test').Page) =>
  (await page.locator('.cm-editor.md-awaiting-edit').count()) === 0 && (await page.locator('.cm-content').getAttribute('contenteditable')) === 'true' ? 'true' : 'false';

test('double-click edit off: the page is editable at once', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world\n'));
  await settings(page, {});
  expect(await editable(page)).toBe('true');
});

test('double-click edit on: read-only until a double-click; Escape ends the edit', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world\n- [ ] task\n'));
  await settings(page, { doubleClickEdit: true });
  expect(await editable(page)).toBe('false');
  // A single click toggles the check box without an edit.
  await page.locator('input.md-task').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toContain('- [x] task');
  expect(await editable(page)).toBe('false');
  // Typing does nothing.
  await page.keyboard.type('zzz');
  expect(await page.evaluate(() => window.__harness.docText('d1'))).not.toContain('zzz');
  await page.locator('.cm-line').first().dblclick();
  expect(await editable(page)).toBe('true');
  await page.keyboard.type('X');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toContain('X');
  await page.keyboard.press('Escape');
  expect(await editable(page)).toBe('false');
});

test('double-click edit on: another document starts read-only; the setting off makes the page editable again', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('a', 'a text\n'));
  await page.evaluate(() => window.__harness.load('b', 'b text\n'));
  await settings(page, { doubleClickEdit: true });
  await page.locator('.cm-line').first().dblclick();
  expect(await editable(page)).toBe('true');
  await page.evaluate(() => window.__harness.activate('a'));
  await frames(page, 2);
  expect(await editable(page)).toBe('false');
  await settings(page, { doubleClickEdit: false });
  expect(await editable(page)).toBe('true');
});

test('double-click edit on: a read-only document stays read-only after a double-click', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('ro', 'locked\n', { writable: false }));
  await settings(page, { doubleClickEdit: true });
  await page.locator('.cm-line').first().dblclick();
  expect(await editable(page)).toBe('false');
});

test('vim on: Normal mode keys do not type; i enters Insert mode; Escape leaves it', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello\n'));
  await settings(page, { vim: true });
  await expect(page.locator('.cm-fat-cursor, .cm-vimMode').first()).toBeAttached({ timeout: 10_000 });
  await page.locator('.cm-line').first().click();
  await page.keyboard.type('x');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).not.toContain('xhello');
  await page.keyboard.press('Home');
  await page.keyboard.type('iAB');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toContain('AB');
});

test('vim on: a yank flashes the yanked text and asks the IDE to write the system clipboard', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world\n'));
  await settings(page, { vim: true });
  await expect(page.locator('.cm-fat-cursor, .cm-vimMode').first()).toBeAttached({ timeout: 10_000 });
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.type('yiw');
  await expect(page.locator('.md-yank-flash')).toHaveText('hello');
  await expect(page.locator('.md-yank-flash')).toHaveCount(0);
  await expect.poll(async () => (await sent(page, 'command')).filter((m) => m['name'] === 'copyText')).toEqual([{ type: 'command', docId: 'd1', name: 'copyText', text: 'hello' }]);
});

test('vim and double-click edit on: Escape in Insert mode stays in the edit; in Normal mode it ends it', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello\n'));
  await settings(page, { vim: true, doubleClickEdit: true });
  await page.locator('.cm-line').first().dblclick();
  await page.keyboard.type('i');
  await page.keyboard.press('Escape');
  expect(await editable(page)).toBe('true');
  await page.keyboard.press('Escape');
  expect(await editable(page)).toBe('false');
});

test('vim on: mappings from the vimrc apply; a later settings message without them removes them', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello\n'));
  await settings(page, { vim: true, vimrc: [{ mode: 'normal', remap: false, lhs: 'Z', rhs: 'x' }] });
  await expect(page.locator('.cm-fat-cursor').first()).toBeAttached({ timeout: 10_000 });
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Z');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('ello\n');
  await settings(page, { vim: true, vimrc: [] });
  await page.keyboard.press('Z');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('ello\n');
});

test('double-click edit on: a single click on a table keeps it rendered; a double-click opens the cell editor; Escape ends both', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  const text = 'text\n\n| A | B |\n| - | - |\n| one two | 2 |\n';
  await page.evaluate((t) => window.__harness.load('d1', t), text);
  await settings(page, { doubleClickEdit: true, tableCellPopup: false });
  await expect(page.locator('.md-table')).toHaveCount(1);
  const cell = page.locator('.md-table td').first();
  await cell.click();
  await frames(page, 2);
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await editable(page)).toBe('false');
  await cell.dblclick();
  await expect(page.locator('.md-table-cell-editor')).toHaveValue('one two');
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[text.indexOf('one'), text.indexOf('one')]]);
  expect(await editable(page)).toBe('true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.md-table-cell-editor')).toHaveCount(0);
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await editable(page)).toBe('false');
});

test('double-click edit on: text can be selected and copied without an edit; typing does nothing', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world\n'));
  await settings(page, { doubleClickEdit: true });
  const box = await page.locator('.cm-line').first().boundingBox();
  if (!box) throw new Error('no line');
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('hello world');
  await page.keyboard.type('zzz');
  await page.keyboard.press('Backspace');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe('hello world\n');
  expect(await editable(page)).toBe('false');
});

test('double-click edit on: text in a rendered table and in a code block can be selected; the table stays rendered', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', '```js\nconst a = 1;\n```\n\n| A | B |\n| - | - |\n| one two | three |\n'));
  await settings(page, { doubleClickEdit: true });
  const drag = async (selector: string) => {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`no box for ${selector}`);
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await frames(page, 2);
    return page.evaluate(() => window.getSelection()?.toString());
  };
  expect(await drag('.cm-line:has-text("const a")')).toBe('const a = 1;');
  expect(await drag('.md-table td:has-text("one two")')).toBe('one two');
  await expect(page.locator('.md-table')).toHaveCount(1);
  expect(await editable(page)).toBe('false');
});

test('double-click edit on: Ctrl+C on a rendered table selection copies the shown text and HTML; right-click sends tableSelection', async ({ page, context, guard }) => {
  void guard;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://markdone.local' });
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'text\n\n| A | **B** |\n| - | - |\n| 1 | 2 |\n'));
  await settings(page, { doubleClickEdit: true });
  const a = await page.locator('.md-table th').first().boundingBox();
  const two = await page.locator('.md-table td').last().boundingBox();
  if (!a || !two) throw new Error('no cell');
  await page.mouse.move(a.x + 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(two.x + two.width - 2, two.y + two.height / 2, { steps: 5 });
  await page.mouse.up();
  await frames(page, 2);
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('A\tB\n1\t2');
  const html = await page.evaluate(async () => {
    const item = (await navigator.clipboard.read())[0];
    return item?.types.includes('text/html') ? (await item.getType('text/html')).text() : '';
  });
  expect(html).toContain('<table');
  expect(html).toContain('<td');
  await page.locator('.md-table td').last().click({ button: 'right' });
  await frames(page, 2);
  const menus = (await sent(page, 'command')).filter((c) => c['name'] === 'contextMenu');
  expect(menus.at(-1)?.['tableSelection']).toBe(true);
  await expect(page.locator('.md-table')).toHaveCount(1);
});

test('double-click edit on: a click in the edited block keeps the edit; a click in another block ends it', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'first paragraph here\n\nsecond paragraph here\n'));
  await settings(page, { doubleClickEdit: true });
  await page.locator('.cm-line:has-text("first")').dblclick();
  expect(await editable(page)).toBe('true');
  await page.locator('.cm-line:has-text("first")').click({ position: { x: 5, y: 5 } });
  expect(await editable(page)).toBe('true');
  await page.keyboard.type('X');
  await page.locator('.cm-line:has-text("second")').click();
  expect(await editable(page)).toBe('false');
  await page.keyboard.type('Y');
  await page.evaluate(() => window.__harness.settled());
  const text = await page.evaluate(() => window.__harness.docText('d1'));
  expect(text).toContain('X');
  expect(text).not.toContain('Y');
  // A double-click in the other block starts a new edit there.
  await page.locator('.cm-line:has-text("second")').dblclick();
  expect(await editable(page)).toBe('true');
});

test('vim and double-click edit on: waiting shows the Vim caret and visual mode; i starts the edit', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'first line\n\nsecond line\n'));
  await settings(page, { vim: true, doubleClickEdit: true });
  await page.locator('.cm-line:has-text("first")').click();
  await expect(page.locator('.cm-fat-cursor')).toBeVisible({ timeout: 10_000 });
  // Visual mode: the selection is drawn, nothing changes, the page still waits.
  await page.keyboard.press('0');
  await page.keyboard.press('v');
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  await expect(page.locator('.cm-selectionBackground').first()).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await editable(page)).toBe('false');
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe('first line\n\nsecond line\n');
  // `i` is Insert mode: the edit starts and typing works.
  await page.keyboard.press('i');
  expect(await editable(page)).toBe('true');
  await page.keyboard.type('AB');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toContain('AB');
});

test('vim and double-click edit on: a change command starts the edit; a click in another block ends it in Normal mode', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'first line\n\nsecond line\n'));
  await settings(page, { vim: true, doubleClickEdit: true });
  await page.locator('.cm-line:has-text("first")').click();
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe('irst line\n\nsecond line\n');
  expect(await editable(page)).toBe('true');
  // Insert mode, then a click in the other block ends the edit; the next edit starts in Normal mode.
  await page.keyboard.press('i');
  await page.locator('.cm-line:has-text("second")').click();
  expect(await editable(page)).toBe('false');
  await page.keyboard.press('0');
  await page.keyboard.press('x');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe('irst line\n\necond line\n');
});

test('vim on: a visual selection is also painted as a mark on the text', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', '```js\nconst alpha = 1;\n```\n\nhello world\n'));
  await settings(page, { vim: true });
  await page.locator('.cm-line:has-text("const alpha")').click();
  await page.keyboard.press('0');
  await page.keyboard.press('v');
  for (let i = 0; i < 4; i++) await page.keyboard.press('l');
  await expect(page.locator('.md-vim-selection')).toHaveText('const');
  await page.keyboard.press('Escape');
  await expect(page.locator('.md-vim-selection')).toHaveCount(0);
});

test('vim on: arrow keys go through Vim (visual mode selects with them)', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world here\nsecond line of text\n'));
  await settings(page, { vim: true });
  await page.locator('.cm-line').first().click({ position: { x: 20, y: 6 } });
  await page.keyboard.press('0');
  await page.keyboard.press('v');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('.md-vim-selection')).toHaveText('hello');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.md-vim-selection')).toHaveCount(2);
});

test('focus of the editor content is reported to the IDE; search and the table-cell editor report false', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'text\n\n| A | B |\n| - | - |\n| one | 2 |\n'));
  await settings(page, { tableCellPopup: false });
  const line = page.locator('.cm-line').first();
  await line.click();
  await page.keyboard.press('Control+f');
  await expect(page.locator('.cm-search input[name="search"]')).toBeFocused();
  await line.click();
  await frames(page, 2);
  expect(await focusReports(page)).toEqual([true, false, true]);
  await page.locator('.md-table td').first().click();
  await expect(page.locator('.md-table-cell-editor')).toBeFocused();
  expect((await focusReports(page)).at(-1)).toBe(false);
});

test('typing a Markdown delimiter over a selection wraps it and keeps the inner text selected', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b'));
  await settings(page, {});
  await page.locator('.cm-line').first().click();
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  await page.keyboard.type('**~~');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.docText('d1'))).toBe('a **~~word~~** b');
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a **~~word~~** b');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[6, 10]]);
});

test('a dead-key delimiter over a selection wraps it and keeps the inner text selected', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b'));
  await settings(page, {});
  await page.locator('.cm-line').first().click();
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Dead', code: 'Equal' });
  await cdp.send('Input.imeSetComposition', { text: '~', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: '~' });
  await frames(page, 2);
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a ~word~ b');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[3, 7]]);
});

test('format palette: shows above a selection, Bold toggles it, Escape hides it; hidden while the mouse selects', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b\n\nsecond line of text\n'));
  await settings(page, {});
  const palette = page.locator('.md-format-palette');
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(palette).toBeVisible();
  await palette.locator('.md-format-button[title="Bold"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a **word** b\n\nsecond line of text\n');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[4, 8]]);
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  const box = await page.locator('.cm-line:has-text("second")').boundingBox();
  const x = box?.x ?? 0;
  const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
  await page.mouse.move(x + 2, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 5 });
  await frames(page, 2);
  await expect(palette).toHaveCount(0);
  await page.mouse.up();
  await expect(palette).toBeVisible();
});

test('format palette setting: off, a selection shows no palette; on, it shows; off again hides the open palette', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b\n'));
  await settings(page, { formatPalette: false });
  const palette = page.locator('.md-format-palette');
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  await frames(page, 2);
  await expect(palette).toHaveCount(0);
  await settings(page, { formatPalette: true });
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  await expect(palette).toBeVisible();
  await settings(page, { formatPalette: false });
  await expect(palette).toHaveCount(0);
});

test('format palette: list buttons toggle on the selected lines and the Header menu sets the level after a list marker', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'one\n\ntwo'));
  await settings(page, {});
  const palette = page.locator('.md-format-palette');
  const hostText = () => page.evaluate(() => window.__harness.hostText('d1'));
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[0, 8]] }));
  await palette.locator('.md-format-button[title="Numbered list"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await hostText()).toBe('1. one\n\n2. two');
  await palette.locator('.md-format-button[title="Numbered list"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await hostText()).toBe('one\n\ntwo');
  await palette.locator('.md-format-button[title="Header"]').click();
  await palette.locator('.md-format-header-item', { hasText: 'H2' }).click();
  await page.evaluate(() => window.__harness.settled());
  expect(await hostText()).toBe('## one\n\n## two');
  await page.evaluate(() => window.__harness.load('d2', '- item'));
  await frames(page, 2);
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  await palette.locator('.md-format-button[title="Header"]').click();
  await palette.locator('.md-format-header-item', { hasText: 'H2' }).click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d2'))).toBe('- ## item');
});

test('format palette: a hex color wraps the selection in a span and replaces its color; html off hides the Color button', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b'));
  await settings(page, {});
  const palette = page.locator('.md-format-palette');
  const hex = palette.locator('.md-format-hex');
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[2, 6]] }));
  await palette.locator('.md-format-button[title="Color"]').click();
  await hex.fill('00ff00');
  await hex.press('Enter');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a <span style="color:#00ff00">word</span> b');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[30, 34]]);
  await palette.locator('.md-format-button[title="Color"]').click();
  await hex.fill('#ff0000');
  await hex.press('Enter');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a <span style="color:#ff0000">word</span> b');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[30, 34]]);
  await palette.locator('.md-format-button[title="Color"]').click();
  await palette.locator('input[type="color"]').evaluate((input: HTMLInputElement) => {
    input.value = '#0000ff';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a <span style="color:#ff0000">word</span> b');
  await expect(hex).toHaveValue('#0000ff');
  await palette.locator('.md-format-button[title="Apply color"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a <span style="color:#0000ff">word</span> b');
  await settings(page, { html: false });
  await expect(palette).toBeVisible();
  await expect(palette.locator('.md-format-button[title="Color"]')).toBeHidden();
});

test('vim on: Bold on a visual selection formats it and Vim stays in visual mode', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b\n'));
  await settings(page, { vim: true });
  await expect(page.locator('.cm-fat-cursor').first()).toBeAttached({ timeout: 10_000 });
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('0');
  await page.keyboard.press('w');
  await page.keyboard.press('v');
  await page.keyboard.press('e');
  await page.locator('.md-format-palette .md-format-button[title="Bold"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a **word** b\n');
  // In visual mode `d` deletes the selection; in Normal mode it only waits for a motion.
  await page.keyboard.press('d');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a **** b\n');
});

test('double-click edit on: Bold on a mouse selection starts the edit, formats it and keeps it selected', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a word b\n'));
  await settings(page, { doubleClickEdit: true });
  const word = await page.locator('.cm-line').first().evaluate((line) => {
    const text = line.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 6);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(word.left + 1, word.y);
  await page.mouse.down();
  await page.mouse.move(word.right - 1, word.y, { steps: 5 });
  await page.mouse.up();
  await page.locator('.md-format-palette .md-format-button[title="Bold"]').click();
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a **word** b\n');
  expect(await editable(page)).toBe('true');
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[4, 8]]);
});

test('double-click edit on: Bold on a mouse selection in a rendered table cell opens the cell editor and formats the matching source', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await settings(page, { doubleClickEdit: true });
  /** Selects `two` in the rendered cell, then clicks Bold, or applies `color` with the hex field and OK. */
  const formatInCell = async (id: string, cell: string, color: string | null) => {
    await page.evaluate((d) => window.__harness.load(d.id, `text\n\n| A | B |\n| - | - |\n| ${d.cell} | 2 |\n`), { id, cell });
    await frames(page, 2);
    const word = await page.locator('.md-table td').first().evaluate((td) => {
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const index = (node.textContent ?? '').indexOf('two');
        if (index === -1) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 3);
        const rect = range.getBoundingClientRect();
        return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
      }
      throw new Error('no "two" in the cell');
    });
    await page.mouse.move(word.left + 1, word.y);
    await page.mouse.down();
    await page.mouse.move(word.right - 1, word.y, { steps: 5 });
    await page.mouse.up();
    const palette = page.locator('.md-cell-format-palette');
    if (color === null) {
      await palette.locator('.md-format-button[title="Bold"]').click();
    } else {
      await palette.locator('.md-format-button[title="Color"]').click();
      await palette.locator('.md-format-hex').click();
      await page.keyboard.type(color);
      await palette.locator('.md-format-color-ok').click();
    }
    await page.evaluate(() => window.__harness.settled());
    const field = page.locator('.md-table-cell-editor');
    return {
      value: await field.inputValue(),
      selected: await field.evaluate((element: HTMLTextAreaElement) => element.value.slice(element.selectionStart, element.selectionEnd)),
      host: await page.evaluate((i) => window.__harness.hostText(i), id),
    };
  };
  expect(await formatInCell('d1', 'one two', null)).toEqual({ value: 'one **two**', selected: 'two', host: 'text\n\n| A | B |\n| - | - |\n| one **two** | 2 |\n' });
  expect(await editable(page)).toBe('true');
  expect(await formatInCell('d2', '**one** two', null)).toEqual({ value: '**one** **two**', selected: 'two', host: 'text\n\n| A | B |\n| - | - |\n| **one** **two** | 2 |\n' });
  expect(await formatInCell('d3', 'one two', '00ff00')).toEqual({
    value: 'one <span style="color:#00ff00">two</span>',
    selected: 'two',
    host: 'text\n\n| A | B |\n| - | - |\n| one <span style="color:#00ff00">two</span> | 2 |\n',
  });
});
