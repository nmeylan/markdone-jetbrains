import type { Page } from '@playwright/test';

import { expect, gotoHarness, test } from './fixtures';
import { frames, sent } from './helpers';

/* L2 IntelliJ editor actions (protocol 2.12): `editorAction` runs the mapped command on the active document. */

const SETTINGS = { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', vimrc: [] } as const;

type Stop = 'none' | 'start' | 'end' | 'both';
interface Policy {
  word: Stop;
  line: Stop;
}
const DEFAULT_POLICY: Policy = { word: 'start', line: 'both' };

/** Sends `editorAction` for `d1` (or `docId`) and returns the selection after it. */
async function run(page: Page, action: string, options: { docId?: string; backward?: Policy; forward?: Policy } = {}): Promise<number[][]> {
  const msg = { type: 'editorAction', docId: options.docId ?? 'd1', action, caretStops: { backward: options.backward ?? DEFAULT_POLICY, forward: options.forward ?? DEFAULT_POLICY } };
  await page.evaluate((m) => window.__harness.send(m), msg);
  return page.evaluate(() => window.__harness.selection());
}

const docText = (page: Page) => page.evaluate(() => window.__harness.docText('d1'));

test('select word grows to the word then the paragraph, unselect word shrinks back; another selection change clears the stack', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', '# Title\n\n- item one two\n'));
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 17 }));
  expect(await run(page, 'EditorSelectWord')).toEqual([[16, 19]]);
  expect(await run(page, 'EditorSelectWord')).toEqual([[11, 23]]);
  expect(await run(page, 'EditorUnSelectWord')).toEqual([[16, 19]]);
  expect(await run(page, 'EditorLineEndWithSelection')).toEqual([[16, 23]]);
  expect(await run(page, 'EditorUnSelectWord')).toEqual([[16, 23]]);
  expect(await run(page, 'EditorTextStart')).toEqual([[0, 0]]);
});

test('duplicate, join, move and delete lines edit the active document only', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'a\n  b\n\nc\n'));
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 0 }));
  await run(page, 'EditorDuplicate');
  expect(await docText(page)).toBe('a\na\n  b\n\nc\n');
  await run(page, 'EditorJoinLines');
  expect(await docText(page)).toBe('a\na b\n\nc\n');
  await run(page, 'EditorJoinLines');
  expect(await docText(page)).toBe('a\na b\nc\n');
  await run(page, 'MoveLineDown');
  expect(await docText(page)).toBe('a\nc\na b\n');
  await run(page, 'EditorDeleteLine');
  expect(await docText(page)).toBe('a\nc\n');
  // A caret duplicates its line; a selected range is copied after itself and the copy is selected.
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[0, 0], [2, 3]] }));
  expect(await run(page, 'EditorDuplicate')).toEqual([[2, 2], [5, 6]]);
  expect(await docText(page)).toBe('a\na\ncc\n');
  await page.evaluate(() => window.__harness.edit({ kind: 'select', ranges: [[4, 6]] }));
  expect(await run(page, 'EditorDuplicate')).toEqual([[6, 8]]);
  expect(await docText(page)).toBe('a\na\ncccc\n');
  await run(page, 'EditorDeleteLine', { docId: 'other' });
  expect(await docText(page)).toBe('a\na\ncccc\n');
  await page.evaluate(() => window.__harness.settled());
  expect(await page.evaluate(() => window.__harness.hostText('d1'))).toBe('a\na\ncccc\n');
});

test('while the page waits for a double-click, edit actions do nothing and caret moves run', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'hello world\n'));
  await page.evaluate((m) => window.__harness.send(m), { ...SETTINGS, doubleClickEdit: true });
  await frames(page, 3);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 0 }));
  await run(page, 'EditorDeleteLine');
  expect(await docText(page)).toBe('hello world\n');
  expect(await run(page, 'EditorLineEnd')).toEqual([[11, 11]]);
});

test('word moves stop where the caret stops of the IDE say', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'foo bar\nbaz'));
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 0 }));
  expect(await run(page, 'EditorNextWord', { forward: { word: 'end', line: 'none' } })).toEqual([[3, 3]]);
  expect(await run(page, 'EditorNextWord', { forward: { word: 'start', line: 'none' } })).toEqual([[4, 4]]);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 7 }));
  expect(await run(page, 'EditorNextWordWithSelection', { forward: { word: 'end', line: 'start' } })).toEqual([[7, 8]]);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 5 }));
  expect(await run(page, 'EditorPreviousWord', { backward: { word: 'start', line: 'none' } })).toEqual([[4, 4]]);
});

test('the IDE undo with the focus in the inline cell field goes back to the IDE as the undo command', async ({ page, guard }) => {
  void guard;
  await gotoHarness(page);
  await page.evaluate(() => window.__harness.load('d1', 'Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |\n'));
  await page.evaluate((m) => window.__harness.send(m), { ...SETTINGS, tableCellPopup: false });
  await page.evaluate(() => (window.__harness.options.autoUndo = false));
  await frames(page, 3);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 0 }));
  await page.locator('.md-table td', { hasText: '2' }).click();
  const field = page.locator('.md-table-cell-editor');
  await expect(field).toBeFocused();
  await run(page, '$Undo');
  expect((await sent(page, 'command')).map((c) => c['name'])).toEqual(['undo']);
  await expect(field).toBeFocused();
});
