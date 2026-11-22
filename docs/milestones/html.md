# Raw HTML rendering — milestone notes

Plan: `nmey/HTML.md`.

## Step 1 — Spike and perf baseline

The spike ran on a throwaway copy of `web/`. No source change is in the commit.

### Bundle: DOMPurify is shared

Probe: a lazy chunk `web/src/heavy/html.ts` that imports `dompurify`, loaded with a dynamic
`import('./heavy/html')` from `live-preview.ts`. Build: `vite build --mode harness`.

- Without `html.ts`: DOMPurify is inside Mermaid's chunk `chunk-DU6HZSFF-*.js` (237 220 B).
- With `html.ts`: the bundler moves DOMPurify into its own chunk `purify.es-*.js` (28 497 B,
  11 317 B gzip -9). `mermaid-*.js`, `chunk-DU6HZSFF-*.js` (now 208 610 B) and `html-*.js` all
  import this one chunk. There is one copy of DOMPurify in the bundle.
- `html-*.js`: 618 B (minimal probe). Total `assets/*.js` delta: +952 B (html chunk, chunk
  split overhead, the dynamic import in `live-preview-*.js`: +154 B).
- The entry chunks (`main-*.js`, `live-preview-*.js`) contain no DOMPurify code, only the
  preload file name. `initialJsBundleGzipKB` does not change.

### Harness (real page CSP): fragment and hook work

Probe in Playwright with the fixture guard (CSP header of PLAN.md §6.3):

- `DOMPurify.sanitize(src, { RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS, ALLOWED_ATTR })` returns a
  `DocumentFragment`; it can be appended to the page.
- `uponSanitizeAttribute` hook added before the call and removed in `finally` (by function
  reference) works per tag: `title` kept on `<abbr>`, removed on `<p>`. A later call without the
  hook keeps `title` on `<p>`, so the removal works.
- DOM post-processing of the fragment works: `a[href]` replaced by `span.md-link[data-href]`
  (children moved). `<script>` and `onerror` removed; nothing executed.
- No request outside `https://markdone.local/`.

Findings for the next steps:

1. CSP report on parse: Chrome reports `script-src-attr inline` for each inline handler
   (`onclick`, `onerror`, ...) when the HTML is parsed, also by `DOMParser` (DOMPurify's inert
   document). The handler does not run; the report comes before DOMPurify removes the
   attribute. Tests with `on*` attributes must add `'script-src-attr inline'` to
   `guard.expectedViolations` (as `heavy.spec.ts` does for Mermaid).
2. Shared instance, Mermaid hooks: Mermaid adds two permanent global hooks on the same
   DOMPurify instance when it first sanitizes a label (`beforeSanitizeAttributes` /
   `afterSanitizeAttributes`): for `<a target>` it keeps `target` through the temporary
   attribute `data-temp-href-target` and adds `rel="noopener"`. After Mermaid has loaded, these
   hooks also run on our calls. With the default `ALLOW_DATA_ATTR: true`, an `<a target>`
   keeps `target` in our output. The `a` → `span.md-link` post-processing removes the `<a>`, so
   this has no effect if it runs on every `<a>`. Our hook must stay a per-call add/remove so
   Mermaid is not affected.

### Baseline perf (unchanged code)

`scripts/check-full.sh` on commit `e8426ae` (exit 0). Full file:
`docs/milestones/html-perf-baseline.json`.

| Metric | Value | Budget |
|---|---|---|
| initialJsBundleGzipKB | 139.2 KB | 250 |
| keystrokeProcessing5000LinesMs | 2.4 ms | 16 |
| keystrokeToFrame5000LinesMs | 16.6 ms | 33 |
| editModeColdOpenMs | 499 ms | 1000 |
| editModeWarmOpen5000LinesMs | 70 ms | 150 |
| modeSwitchNoChangeMs | 38.8 ms | 50 |
| startupImpactMs | 0.9 ms | 2 |
| keystrokeProcessingHugeMs | 2.6 ms | 16 |
| keystrokeToFrameHugeMs | 16.2 ms | 33 |
| tabSwitchMs | 38 ms | 50 |
| jumpToEndHugeMs | 59.5 ms | 100 |
| externalChangeMs | 2.3 ms | 16 |
| jsHeapPerDocMediumMB | 0.4 MB | 10 |
| rendererPss3DocsMB | 217.2 MB | 200 (within the 10 % margin) |
| keystrokeToDocumentMs | 15.2 ms | 36.7 |
| patchApplyEdtMs | 3 ms | 5 |
| undoRoundTripMs | 14 ms | 33 |
| cssSwapMs | 20.3 ms | 50 |
| webKeystrokeProcessingMathHeavyMs | 3.3 ms | 16 |
| webKeystrokeToFrameMathHeavyMs | 16.8 ms | 33 |
| webKeystrokeProcessingMermaidHeavyMs | 2.1 ms | 16 |
| webKeystrokeToFrameMermaidHeavyMs | 16.2 ms | 33 |
| webKeystrokeProcessingCodeHeavyMs | 2 ms | 16 |
| webKeystrokeToFrameCodeHeavyMs | 16.2 ms | 33 |
| webKeystrokeProcessingCodeBlockMs | 2.1 ms | 16 |
| webKeystrokeToFrameCodeBlockMs | 16.2 ms | 33 |
| drawioFirstRenderMs | 168 ms | — |
| webKeystrokeProcessingDrawioHeavyMs | 4.9 ms | — |
| webKeystrokeToFrameDrawioHeavyMs | 16.2 ms | — |

## Step 4 — Block widget and HTML link clicks

### Changed test expectations (checkpoint §9.5, approved 2026-11-22)

- `web/test/e2e/page.spec.ts` `raw HTML never executes; HTML blocks render only through the
  sanitizer` (was `raw HTML never executes and is shown as source`). Reason: HTML blocks now
  render through the allowlist sanitizer, so the `<img src=x onerror=…>` block of
  `security/xss.md` is an `<img>` in the page. The test no longer expects zero `img`; it expects
  `window.__xss` undefined, no `script`, `iframe` or `a` in `#app`, and every `img` `src` on
  `https://markdone.local/` (an image that is not loaded is the placeholder `span`). It adds
  `script-src-attr inline` to the expected CSP reports: the sanitizer's inert parse reports the
  handler (step 1, finding 1); the handler does not run.
- `web/test/e2e/editor.spec.ts` `zero change: every corpus file …`. Reason: the HTML blocks of
  `security/xss.md` and `security/html-sanitizer.md` now go through the sanitizer, whose inert
  parse reports `script-src-attr inline` and `base-uri https://evil.example/` (steps 1 and 3).
  Both are added to the expected CSP reports; nothing runs.

## Step 6 — Anchor links

### Changed test expectations (checkpoint §9.4, approved 2026-11-22)

- `web/test/e2e/page.spec.ts` `Ctrl/Cmd-click on a link sends link (not for #anchor) and does
  not navigate` (was `Ctrl/Cmd-click on a link sends link and does not navigate`). Reason: a
  Ctrl/Cmd-click on `#top` now scrolls in the page (`findAnchor`, `web/src/anchors.ts`) and does
  not send `link` with `kind: 'anchor'`. The test no longer expects the `#top` message. The
  scrolling is tested in `web/test/e2e/html.spec.ts` `anchors: …`.

## Step 8 — Evidence

### Tests per layer

- L1 (vitest, `web/test/unit/`):
  - `html-tags.test.ts`: `unclosedTags` (6 tests), `inlineHtmlPairs` (5 tests).
  - `anchors.test.ts`: `findAnchor` (10 tests), `findAnchor on the corpus` (one test per corpus
    file: the line scan gives the full-parse result).
  - `table-image.test.ts`: `inline HTML: <br>, format pairs, <a id>, <a href>; an unmatched tag or
    <img> stays source`.
- L2 (Playwright, `web/test/e2e/`):
  - `html.spec.ts`: `sanitizer: html-sanitizer.md keeps only allowlisted tags and per-tag
    attributes, no <a>, local images, nothing runs`; `sanitizer: its per-tag hook does not reach
    Mermaid; …`; `blocks: html-blocks.md renders …`; `blocks: a click on a summary toggles its
    details …`; `blocks: with double-click edit, …`; `blocks: Ctrl/Cmd-click on a link in an HTML
    block sends link`; `anchors: Ctrl/Cmd-click on #x scrolls …`; `setting: html off shows all
    HTML as source, …`; `inline: <kbd>, <br> and <a id> in a heading render as decorations; …`;
    `inline: decorations are bounded by the visible range, not the document`.
  - `page.spec.ts`: `raw HTML never executes; HTML blocks render only through the sanitizer`;
    `Ctrl/Cmd-click on a link sends link (not for #anchor) and does not navigate`.
  - `editor.spec.ts`: `zero change: every corpus file …` (with `security/html-sanitizer.md` and
    `styles/html-blocks.md`); `decoration work per update does not grow with the document
    (medium vs huge)` (unchanged).
- L2/L6 (`perf.spec.ts`): `HTML blocks: widget builds while opening and typing among 300 blocks
  (htmlBuilds)`: 17 builds for 300 blocks (the blocks near the viewport only). The test expects
  the same count before and after the 50 keystrokes (no build while typing). `htmlBuilds` is in `perf-budget.json` without a target.
- L4: `protocol.test.ts` `raw HTML setting (protocol v2.8, protocol/fixtures/messages/html.json)`;
  `SharedBrowserServiceTest.testSettingsMessageHasTheHtmlField`; `MdSettingsTest.testHtmlSetting`.
- L5 (`scripts/e2e.sh`, both JCEF modes): `t28i_readmeWithHtml`: `html/README.md` with a
  `<p align="center"><img src="img/logo.png">` block; the image loads from `/file/` (200,
  naturalWidth 16); a Ctrl+click (Robot) on the TOC link `[Install](#install)` puts the heading
  5 px below the page top; layout stays Edit, the caret does not move, no request outside
  `https://markdone.local/`, no `Document` change.

### Changed test expectations

- L5 `JcefModeSuite.t20_livePreviewClassesAndCaretLineMarkers` (`LIVE_PREVIEW_CHECK`, user
  decision 2026-11-22). Reason: the HTML block `<div class="raw">raw <b>HTML</b></div>` of
  `styles/live-preview.md` now renders as a sanitized `.md-html` block widget (step 4), not as an
  `md-html-source` line. The check now waits (at most 5 s, for the lazy sanitizer chunk) for an
  `.md-html` widget with the text `raw HTML`, a `<b>` and no `md-html-source`. The inline
  `<span>` line still expects `md-html-source` (`span` is not an inline pattern).

### L5 `t28e_largeFileSourceOnlyWithBanner` (not related to this branch)

It fails in a full `scripts/e2e.sh` run and passes alone. Minimal repro: `E2E_TESTS='t02|t28e'`
(any earlier Edit-mode use) fails with `Timeout after 10000 ms: large-file banner`; `t28c|t28e`
passes. The same `t02|t28e` run on `master` (`e8426ae`, a worktree) fails the same way.
Deleted in `632aaba` (user decision), with the helpers only it used: `banners()`,
`LARGE_LIMIT_FILE` and its project file `m5/large-limit.md`, the Driver interface
`EditorNotificationPanel` and `MdSettings.setLargeFileLimitMb` in `Remote.kt`.

### Screenshot baselines

No screenshot baseline changed on this branch.

### perf.json vs the step 1 baseline

`scripts/check-full.sh` and `scripts/e2e.sh` on this branch (load average 13–18 during the runs).
Metrics more than 10 % over the baseline were run again; the table gives the first value and the
re-run.

| Metric | Baseline | Branch | Re-run | Budget |
|---|---|---|---|---|
| initialJsBundleGzipKB | 139.2 | 142.4 | — | 250 |
| keystrokeProcessing5000LinesMs | 2.4 | 2.6 | 3.1 | 16 |
| keystrokeToFrame5000LinesMs | 16.6 | 16.7 | 16.3 | 33 |
| editModeColdOpenMs | 499 | 519 | — | 1000 |
| editModeWarmOpen5000LinesMs | 70 | 59 | — | 150 |
| modeSwitchNoChangeMs | 38.8 | 41 | — | 50 |
| startupImpactMs | 0.9 | 1.2 | 0.8 | 2 |
| keystrokeProcessingHugeMs | 2.6 | 4.5 | 3.2 | 16 |
| keystrokeToFrameHugeMs | 16.2 | 16.1 | 16 | 33 |
| tabSwitchMs | 38 | 42 | 41 | 50 |
| jumpToEndHugeMs | 59.5 | 62.2 | — | 100 |
| hugeEditModeOpenMs | — | 159 | — | 1000 |
| externalChangeMs | 2.3 | 1.9 | — | 16 |
| jsHeapPerDocMediumMB | 0.4 | 0.4 | — | 10 |
| rendererPss3DocsMB | 217.2 | 214.7 | — | 200 |
| keystrokeToDocumentMs | 15.2 | 23.3 | 22.6 | 36.7 |
| patchApplyEdtMs | 3 | 4 | 4 | 5 |
| undoRoundTripMs | 14 | 21 | 50, 29, 64 | 33 |
| cssSwapMs | 20.3 | 20.9 | — | 50 |
| webKeystrokeProcessingHugeStartMs | 3.5 | 4.6 | 4.5 | — |
| webKeystrokeProcessingHugeMiddleMs | 2.8 | 3.5 | 4.0 | — |
| webKeystrokeProcessingCodeHeavyMs | 2 | 2.4 | 2.5 | 16 |
| webKeystrokeProcessingCodeBlockMs | 2.1 | 2.6 | 2.6 | 16 |
| webKeystrokeProcessingMathHeavyMs | 3.3 | 2.4 | — | 16 |
| webKeystrokeProcessingMermaidHeavyMs | 2.1 | 1.4 | — | 16 |
| webKeystrokeProcessingDrawioHeavyMs | 4.9 | 2 | — | — |
| htmlBuilds | — | 17 | — | — (count) |

All budget metrics are in budget in the full runs (`rendererPss3DocsMB` within the 10 % margin, as
in the baseline). Over the baseline after a re-run: `keystrokeToDocumentMs` (+7 ms, IDE side,
no Kotlin change on this branch in that path), `undoRoundTripMs` (29–64 ms in single re-runs
under load, 21 ms in the full run) and huge-document typing processing (+1 ms p95). The machine
was under load; a comparison on `master` under the same load was not made.

### Idle A/B: master vs branch

Same machine, `master` (`e8426ae`, a worktree) and this branch back to back, alternating, 3 runs
each: L5 `E2E_TESTS='t02|t12|t27'` (in-process) and Playwright `perf.spec.ts` `typing latency:
medium.md … and huge.md (end)` / `… huge.md start and middle`. Load average 1.8 before the
first run (2.6–5.2 at the start of each run: the IDE runs raise it). Median of 3 runs.

| Metric | master runs | master median | branch runs | branch median | Branch vs master |
|---|---|---|---|---|---|
| keystrokeToDocumentMs | 14.7, 16.8, 17 | 16.8 | 15.9, 17, 15.8 | 15.9 | −5 % |
| patchApplyEdtMs | 5, 4, 4 | 4 | 6, 5, 4 | 5 | +25 % (1 ms resolution) |
| undoRoundTripMs | 21, 16, 22 | 21 | 17, 21, 17 | 17 | −19 % |
| keystrokeProcessingHugeMs | 2.8, 4.2, 3.3 | 3.3 | 2.5, 3, 2.4 | 2.5 | −24 % |
| keystrokeToFrameHugeMs | 16.2, 16.2, 16.3 | 16.2 | 16.4, 16.2, 16.3 | 16.3 | +1 % |
| webKeystrokeProcessingHugeStartMs | 3.8, 4, 3.5 | 3.8 | 4.9, 3.3, 3 | 3.3 | −13 % |
| webKeystrokeProcessingHugeMiddleMs | 3.5, 2.9, 3.1 | 3.1 | 3.2, 3.1, 2.9 | 3.1 | 0 % |
| keystrokeProcessing5000LinesMs | 2.7, 2.1, 1.9 | 2.1 | 2.6, 3.7, 2.8 | 2.8 | +33 % |

The step 8 numbers above (keystrokeToDocumentMs 22.6–23.3, undoRoundTripMs 21–64) were measured
under load; at idle the branch is at master level on these. More than 10 % over master at the
median: `patchApplyEdtMs` (4 → 5 ms; values are whole ms; branch run 1 was 6 ms, over the 5 ms
budget + 10 %) and `keystrokeProcessing5000LinesMs` (2.1 → 2.8 ms, budget 16).

Accepted (user decision 2026-11-22): no regression. `medium.md` (the 5 000-line document) has no
HTML, so the HTML paths never run on it; 5 alternating L2 runs gave a median of 2.7 ms on master
and 2.3 ms on the branch. The Kotlin patch-apply path is unchanged (only the settings JSON gains
`html`), so `patchApplyEdtMs` 4 → 5 ms is whole-ms noise.
