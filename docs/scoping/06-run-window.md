# Scoping 06: open the run's console page in its own window

Date: 2026-12-03. Base: `main` after the 1.1.0 release. Target version: 1.2.0.
Status: **handover, not built.** The owner asked for it after testing 1.1.0.

## Goal

When a run starts, the console page (the worker tab) opens in a new browser
window on the right half of the screen, and the window that holds the
extension page moves to the left half. The owner then sees the extension's
log and the console page side by side.

## Owner's requirements

1. A setting decides when the console page opens in a new window. Values:
   - `tab-only` (the default): a new window when the extension runs in a
     tab (the popup opened with "Open in a tab", `popup/popup.html?tab=1`);
     a new tab, as today, when the run starts from the toolbar popup.
   - `always`: a new window from both.
   - `never`: a new tab from both (the 1.1.0 behavior).
   - A fourth value the owner named: "only when the extension is opened in
     the window". **Ask the owner what this means before building it.** A
     likely reading: only when the run starts from the toolbar popup (the
     inverse of `tab-only`), named for example `popup-only`.
2. The new window takes the right half of the screen; the window that holds
   the extension tab takes the left half.
3. No screenshot change is needed for the store unless the options page
   layout changes visibly. Keep the options addition small (one select).

## Stretch goal: Chrome split view

The owner asked whether the extension and the console page can show as a
Chrome split view (two tabs side by side in one window). Check the current
`chrome.tabs` reference first. As far as known on 2026-12-03, an extension
cannot create a split view: at most it reads whether a tab is in one. If no
API creates a split, record that in the CHANGELOG entry and stop there.

## Where the code changes

- `extension/background/service-worker.js:117-120`: the worker opens or
  reuses the run's tab with `chrome.tabs.update` / `chrome.tabs.create`.
  For a window, use `chrome.windows.create({ url, focused: true, left, top,
  width, height })` and take `win.tabs[0].id` as the run's tab ID. Every
  later step (the `tab_id` key, `tabs.onRemoved`, the stop on a closed tab)
  stays as it is: closing the window closes the tab.
- The Start message from `extension/popup/popup.js` gets one field that
  says where the popup runs (`tab` or `popup`) and, for a tab, its window
  ID (`chrome.windows.getCurrent()` in the popup). The worker validates the
  field; a missing field means `popup` (older pages).
- The halves: read the screen size in the popup (`window.screen.availLeft`,
  `availTop`, `availWidth`, `availHeight`) and send it with Start; the
  service worker has no `screen`. Left window: `chrome.windows.update(id,
  { state: "normal", left, top, width: half, height })`. Right window: the
  same with `left + half`. A maximized or full-screen window must be set to
  `normal` first, or the update is ignored.
- `extension/common/constants.js`: the new setting key (for example
  `run_window: "tab-only"`) in `DEFAULT_SETTINGS`, its label, and its
  validation in `parseConfig` (settings file stays `schema: 1`; an unknown
  value imports with a notice and keeps the default).
- `extension/options/options.html` and `options.js`: one select with the
  values above.
- No new permission: `chrome.windows.create` and `update` need none.
  `extension/test/ui-pages.cjs` pins the permission list; keep it so.

## Risks to handle

- A reused worker tab (a second run while the first run's tab exists): keep
  today's reuse rule; do not open a second window.
- Multi-monitor and tiling window managers can place windows elsewhere.
  Treat the position as a request; never fail a run on it.
- The owner's own windows: only the window that holds the extension tab
  and the new window are moved, never others.
- A run started from the toolbar popup closes the popup when the new
  window takes focus; Start must already be sent by then (it is today).

## Tests

- `extension/test/worker-harness.mjs`: the fake `chrome` has no `windows`.
  Add `windows.create` and `windows.update` mocks; cases for each setting
  value and both origins (tab, popup); a missing field means popup; the
  stop on a closed run window.
- `extension/test/ui-pages.cjs`: the options select, its default, its save
  and import/export; the Start message carries the origin field.
- `extension/test/compat.cjs`: a 1.1.0 settings file imports into 1.2.0
  with no notice; a 1.2.0 file imports into 1.1.0 with one notice.
- `extension/test/e2e-mock.mjs`: one run started from the popup tab opens
  a second window (Playwright sees a new page in a new window).

## Carried over from the 1.1.0 test audit

- `extension/test/worker-harness.mjs` test 33: add two Skip cases. A
  skipped-by-you result with `enableCommitted` on record must end
  `unverified`. A skipped-by-you result after an Enable refusal ("Enable
  refused by the console") must stay `skipped-by-you`. The code already
  does both (`service-worker.js`, `finishJobUnsafe`); only the tests are
  missing.
- A nested confirmation wait (awaiting enable, then the "ask" API panel)
  must keep `current.resumePhase`. Add a worker-harness case.

## Release

Version 1.2.0. CHANGELOG entry, store release notes, and a short line in
the store Description only if it stays under 4,000 characters (it is 3,967
in 1.1.0, so probably no Description change). The owner tests the ZIP by
hand before the tag, as for 1.1.0.
