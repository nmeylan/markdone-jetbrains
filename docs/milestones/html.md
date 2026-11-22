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
