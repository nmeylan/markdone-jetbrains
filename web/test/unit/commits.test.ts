// L1: which inline code counts as a commit hash, and the commit existence cache with its batching.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_HASHES, commitExists, forgetCommits, receiveCommits, setCommitRequester } from '../../src/commits';
import { codeCommit } from '../../src/live-preview';

const sent: [string, string[]][] = [];

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  setCommitRequester((docId, hashes) => sent.push([docId, hashes]));
});
afterEach(() => {
  forgetCommits('d');
  vi.useRealTimers();
});

describe('commits', () => {
  it('accepts 7 to 40 hex digits only', () => {
    expect(codeCommit('a1b2c3d')).toBe('a1b2c3d');
    expect(codeCommit(' 00093A6 ')).toBe('00093A6');
    expect(codeCommit('a'.repeat(40))).toBe('a'.repeat(40));
    expect(codeCommit('abc12')).toBeNull();
    expect(codeCommit('a'.repeat(41))).toBeNull();
    expect(codeCommit('deadbeeg')).toBeNull();
    expect(codeCommit('src/a.kt')).toBeNull();
  });

  it('asks in batches after a delay, keeps the answers until the document is forgotten', () => {
    for (let i = 0; i < MAX_HASHES + 1; i++) expect(commitExists('d', `abcdef${i.toString(16).padStart(2, '0')}`)).toBe(false);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(30);
    expect(sent.map(([docId, hashes]) => [docId, hashes.length])).toEqual([
      ['d', MAX_HASHES],
      ['d', 1],
    ]);
    // In flight: not asked again.
    commitExists('d', 'abcdef00');
    vi.advanceTimersByTime(50);
    expect(sent).toHaveLength(2);
    receiveCommits('d', ['abcdef00'], ['abcdef01']);
    expect(commitExists('d', 'abcdef00')).toBe(true);
    expect(commitExists('d', 'abcdef01')).toBe(false);
    forgetCommits('d');
    expect(commitExists('d', 'abcdef00')).toBe(false);
  });
});
