/*
 * Commit hashes written as inline code (`9d0bd5c`): the page asks the IDE which of them are commits of a
 * project repository (`commitsExist`, protocol 2.10) and styles only those. Pure state, no DOM access.
 */
import { StateEffect } from '@codemirror/state';

/** Effect that makes the decorations of commit code show the new answers. */
export const commitsChanged = StateEffect.define<null>();

/** Hashes per `commitsExist`. */
export const MAX_HASHES = 16;
const MAX_KNOWN = 2000;
const DELAY_MS = 30;

/** docId → hash → exists. */
const known = new Map<string, Map<string, boolean>>();
/** Requests in flight and queued: `docId` → hashes. */
const pending = new Map<string, Set<string>>();
const queued = new Map<string, Set<string>>();
let timer: ReturnType<typeof setTimeout> | null = null;
let requester: ((docId: string, hashes: string[]) => void) | null = null;

/** Sets the function that sends `commitsExist` for a document. */
export function setCommitRequester(fn: (docId: string, hashes: string[]) => void): void {
  requester = fn;
}

/** True when the IDE said the commit exists. A hash not asked about yet is queued for the next request. */
export function commitExists(docId: string, hash: string): boolean {
  const answer = known.get(docId)?.get(hash);
  if (answer !== undefined) return answer;
  if (pending.get(docId)?.has(hash)) return false;
  let set = queued.get(docId);
  if (!set) queued.set(docId, (set = new Set()));
  set.add(hash);
  timer ??= setTimeout(flush, DELAY_MS);
  return false;
}

function flush(): void {
  timer = null;
  for (const [docId, set] of queued) {
    const hashes = [...set];
    for (let i = 0; i < hashes.length; i += MAX_HASHES) {
      const batch = hashes.slice(i, i + MAX_HASHES);
      let inFlight = pending.get(docId);
      if (!inFlight) pending.set(docId, (inFlight = new Set()));
      for (const hash of batch) inFlight.add(hash);
      requester?.(docId, batch);
    }
  }
  queued.clear();
}

/** `commits` message: stores the answers. */
export function receiveCommits(docId: string, exist: readonly string[], missing: readonly string[]): void {
  let map = known.get(docId);
  if (!map) known.set(docId, (map = new Map()));
  if (map.size >= MAX_KNOWN) map.clear();
  const inFlight = pending.get(docId);
  for (const hash of exist) {
    map.set(hash, true);
    inFlight?.delete(hash);
  }
  for (const hash of missing) {
    map.set(hash, false);
    inFlight?.delete(hash);
  }
}

/** The document was reloaded or closed: forget everything about it. */
export function forgetCommits(docId: string): void {
  known.delete(docId);
  pending.delete(docId);
  queued.delete(docId);
}
