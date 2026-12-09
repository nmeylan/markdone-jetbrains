import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { validateIdeMessage } from '../../src/protocol';

const id = '0123456789abcdef0123456789abcdef';

describe('validateIdeMessage (protocol v2.4)', () => {
  it.each([
    { type: 'open', docId: id, writable: true },
    { type: 'activate', docId: id },
    { type: 'activate', docId: id, top: 120, selection: { anchor: 5, head: 3 } },
    { type: 'activate', docId: id, top: 0 },
    { type: 'close', docId: id },
    { type: 'reload', docId: id },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [{ from: 0, to: 1, insert: 'x' }] },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [], selection: { anchor: 1, head: 2 } },
    { type: 'ack', docId: id, seq: 1, stamp: 42, length: 0 },
    { type: 'reject', docId: id, seq: 1 },
    { type: 'flush', docId: id, seq: 7 },
    { type: 'writable', docId: id, writable: false },
    { type: 'theme', dark: true, fontFamily: 'Inter', fontSizePx: 13, zoom: 1 },
    { type: 'css', global: '', project: null },
    { type: 'settings', remoteImages: true, math: true, mermaid: false, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: false, math: false, mermaid: true, highlight: false, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'compact', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'serif', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: true, colorTheme: 'ide', lineNumbers: 'off', vimrc: [{ mode: 'operator', remap: true, lhs: '<Space>a', rhs: ':w<CR>' }] },
    { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'tokyo-storm', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: false, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'relative', vimrc: [] },
  ])('accepts $type', (msg) => {
    expect(validateIdeMessage(msg)).toBe(msg);
  });

  it.each([
    null,
    'flush',
    [],
    {},
    { type: 'unknown' },
    { type: 'flush', docId: id },
    { type: 'flush', docId: id, seq: '1' },
    { type: 'flush', docId: id, seq: Number.NaN },
    { type: 'flush', docId: id, seq: 1, extra: true },
    { type: 'flush', seq: 1 },
    { type: 'open', docId: id },
    { type: 'theme', dark: 'yes', fontFamily: 'Inter', fontSizePx: 13, zoom: 1 },
    { type: 'css', global: '', project: 3 },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [{ from: 2, to: 1, insert: '' }] },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [{ from: -1, to: 1, insert: '' }] },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [{ from: 0, to: 1.5, insert: '' }] },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [{ from: 0, to: 1, insert: 'x', extra: 1 }] },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: {} },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [], selection: { anchor: 1 } },
    { type: 'change', docId: id, stamp: 3, length: 4, changes: [], selection: null },
    { type: 'ack', docId: id, seq: 1, stamp: 42 },
    { type: 'ack', docId: id, seq: 1, stamp: 42, length: -1 },
    { type: 'change', docId: id, stamp: 3, changes: [] },
    { type: 'change', docId: id, stamp: 3, length: 1.5, changes: [] },
    { type: 'key', docId: id, name: 'undo' },
    { type: 'toString' },
    // Activate (2.4): `top` an offset, `selection` exactly anchor and head.
    { type: 'activate', docId: id, top: -1, selection: { anchor: 0, head: 0 } },
    { type: 'activate', docId: id, top: 1.5 },
    { type: 'activate', docId: id, top: '3' },
    { type: 'activate', docId: id, top: null },
    { type: 'activate', docId: id, top: 0, selection: { anchor: 0 } },
    { type: 'activate', docId: id, top: 0, selection: { anchor: 0, head: 0, from: 0 } },
    { type: 'activate', docId: id, top: 0, scroll: 0 },
    // Settings (2.3): all five fields, exact key set, known style names only.
    { type: 'settings', remoteImages: true },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: true, colorTheme: 'ide', lineNumbers: 'off', vimrc: [{ mode: 'normal', remap: false, lhs: 'a' }] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: true, colorTheme: 'ide', lineNumbers: 'off', vimrc: [{ mode: 'x', remap: false, lhs: 'a', rhs: 'b' }] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', zoom: 1 },
    { type: 'settings', remoteImages: true, math: 'yes', mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: 1, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'Compact' },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'dark' },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: null },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'toString' },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'solarized', lineNumbers: 'off', vimrc: [] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, colorTheme: 'ide', lineNumbers: 'hybrid', vimrc: [] },
    { type: 'settings', remoteImages: true, math: true, mermaid: true, highlight: true, softBreaks: true, drawio: true, drawioPattern: 'drawio:{path}#{page}', html: true, style: 'default', doubleClickEdit: false, formatPalette: true, tableCellPopup: true, notesList: true, noteRanges: true, vim: false, lineNumbers: 'off', vimrc: [] },
  ])('rejects %j', (msg) => {
    expect(validateIdeMessage(msg)).toBeNull();
  });
});

describe('draw.io messages (protocol v2.7, protocol/fixtures/messages/drawio.json)', () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../protocol/fixtures/messages/drawio.json', import.meta.url)), 'utf8')) as {
    settings: Record<string, unknown>;
    fileChanged: Record<string, unknown>;
    invalid: unknown[];
  };

  it('accepts the settings and the fileChanged of the fixture', () => {
    expect(validateIdeMessage(fixture.settings)).toBe(fixture.settings);
    expect(validateIdeMessage(fixture.fileChanged)).toBe(fixture.fileChanged);
  });

  it.each(fixture.invalid.map((m, i) => [i, m] as const))('rejects invalid message %i of the fixture', (_, msg) => {
    expect(validateIdeMessage(msg)).toBeNull();
  });

  it('limits the pattern to 100 characters and the path to 1000', () => {
    expect(validateIdeMessage({ ...fixture.settings, drawioPattern: 'x'.repeat(100) })).not.toBeNull();
    expect(validateIdeMessage({ ...fixture.settings, drawioPattern: 'x'.repeat(101) })).toBeNull();
    expect(validateIdeMessage({ ...fixture.fileChanged, path: 'x'.repeat(1000) })).not.toBeNull();
    expect(validateIdeMessage({ ...fixture.fileChanged, path: 'x'.repeat(1001) })).toBeNull();
  });
});

describe('raw HTML setting (protocol v2.8, protocol/fixtures/messages/html.json)', () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../protocol/fixtures/messages/html.json', import.meta.url)), 'utf8')) as {
    settings: Record<string, unknown>;
    invalid: unknown[];
  };

  it('accepts the settings of the fixture, with html on and off', () => {
    expect(validateIdeMessage(fixture.settings)).toBe(fixture.settings);
    expect(validateIdeMessage({ ...fixture.settings, html: false })).not.toBeNull();
  });

  it.each(fixture.invalid.map((m, i) => [i, m] as const))('rejects invalid message %i of the fixture', (_, msg) => {
    expect(validateIdeMessage(msg)).toBeNull();
  });
});

describe('commit hash answers (protocol v2.10, protocol/fixtures/messages/commits.json)', () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../protocol/fixtures/messages/commits.json', import.meta.url)), 'utf8')) as {
    commits: Record<string, unknown>;
    invalid: unknown[];
  };

  it('accepts the commits of the fixture', () => {
    expect(validateIdeMessage(fixture.commits)).toBe(fixture.commits);
  });

  it.each(fixture.invalid.map((m, i) => [i, m] as const))('rejects invalid message %i of the fixture', (_, msg) => {
    expect(validateIdeMessage(msg)).toBeNull();
  });
});

describe('IntelliJ editor actions (protocol v2.12, protocol/fixtures/messages/editor-action.json)', () => {
  const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../protocol/fixtures/messages/editor-action.json', import.meta.url)), 'utf8')) as {
    ids: string[];
    valid: Record<string, unknown>[];
    invalid: unknown[];
  };

  it('accepts every action ID and every valid message, and rejects the invalid ones', () => {
    expect(fixture.ids).toHaveLength(24);
    for (const action of fixture.ids) {
      expect(validateIdeMessage({ ...fixture.valid[0], action })).not.toBeNull();
    }
    for (const msg of fixture.valid) expect(validateIdeMessage(msg)).toBe(msg);
    for (const msg of fixture.invalid) expect(validateIdeMessage(msg)).toBeNull();
  });
});
