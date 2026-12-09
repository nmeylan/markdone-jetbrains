import type { Page } from '@playwright/test';

import { expect, openHarness, test } from './fixtures';
import { frames, stableTopLine } from './helpers';

/* L2 notes list: entries, line labels after an edit, go to a note on click, collapse, settings. */

const NOTES_DOC = ['# Plan', '', '> rl+2 check these lines', 'alpha', 'beta', 'gamma', '', '> l1 about the title', '> second line'].join('\n');

/** Sends the default settings with the notes list on or off. */
async function notesList(page: Page, on: boolean): Promise<void> {
  await page.evaluate(
    (list) =>
      window.__harness.send({ type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: list, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] }),
    on,
  );
  await frames(page, 3);
}

test('notes list: entries follow edits; a click goes to the note; the header collapses the list', async ({ page, guard }) => {
  void guard;
  const filler: string[] = [];
  for (let index = 0; index < 100; index++) filler.push('x');
  await openHarness(page, `${NOTES_DOC}\n${filler.join('\n')}`);
  await page.evaluate(() => window.__harness.edit({ kind: 'cursor', from: 0 }));
  const toggle = page.locator('.md-notes-toggle');
  const entries = page.locator('.md-notes-entry');
  await expect(toggle).toHaveText('Notes (2)');
  await expect(entries).toHaveText(['L3–L5check these lines', 'L1–L8about the title']);
  await expect(entries.locator('.md-notes-line')).toHaveText(['L3–L5', 'L1–L8']);

  await page.evaluate(() => window.__harness.edit({ kind: 'insert', from: 0, text: '\n' }));
  await expect(entries.locator('.md-notes-line')).toHaveText(['L4–L6', 'L1–L9']);
  await page.evaluate(() => window.__harness.edit({ kind: 'delete', from: 0, to: 1, text: '' }));
  await expect(entries.locator('.md-notes-line')).toHaveText(['L3–L5', 'L1–L8']);

  await entries.nth(1).click();
  expect(await stableTopLine(page)).toBe(8);
  expect(await page.evaluate(() => window.__harness.selection())).toEqual([[56, 56]]);
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect(page.locator('.cm-line').nth(7)).toHaveText('> l1 about the title');

  await toggle.click();
  await expect(page.locator('.md-notes-list')).toBeHidden();
  await expect(toggle).toBeVisible();
});

test('notes list: hidden when turned off in the settings and for a document without notes', async ({ page, guard }) => {
  void guard;
  await openHarness(page, NOTES_DOC);
  const panel = page.locator('.md-notes');
  await expect(panel).toBeVisible();
  await notesList(page, false);
  await expect(panel).toBeHidden();
  await notesList(page, true);
  await expect(panel).toBeVisible();
  await page.evaluate(() => window.__harness.load('d2', '# Title\n\nNo quote here.\n'));
  await expect(panel).toBeHidden();
});
