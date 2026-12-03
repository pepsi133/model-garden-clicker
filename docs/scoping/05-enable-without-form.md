# Scoping 05 (drafted as 04): models that are enabled by the Enable click alone (no questionnaire)

Date: 2026-11-30. Base: `main` at 9843257 (0.9.0). Branch: `claude/happy-fermi-3t3r9l`.
Status: **shipped in 1.1.0** (built as 0.10.0, merged onto the 1.0.0 line 2026-12-03). Earlier status: **built as 0.10.0** on branch `claude/ecstatic-turing-ncxwf2` (2026-12-01), with **D1 = option 1** (the owner's answer). Not released: the tag and the store upload are the owner's steps. See "Build notes" at the end for where the build differs from this plan. Reviewed once by a separate agent before the build (its findings are folded in; the list is in "Review findings and where they are handled").

## Handoff: read this first (for the session that builds it)

You build this in a new session. The owner then tests a **released** version on the real console: from the Chrome Web Store if it is published in time, else from the release ZIP (Load unpacked) with the settings restored through the options page's import. So backward compatibility of settings, stored state and run logs is a requirement, not a nice-to-have (see "Backward compatibility").

Read in this order:

1. This file, completely.
2. `extension/content/actions.js`: `handleModelPage` (line 361), `clickAgreeGuarded` (line 955), `handleAgreements` (line 649).
3. `extension/content/main.js`: `tickInner` (line 208), especially `boundJob`, `handled`, `onRecord` and the retry rule.
4. `extension/background/service-worker.js`: the cross-run guard (lines 170-330), `purchaseOnRecord` (line 330) and its callers, `setPhaseUnsafe`, the watchdog.
5. `extension/common/constants.js`: `STATUS`, `PHASE`, `JOB_UPDATE_FIELDS`, `TIMING_KEYS`, `TIMING_BOUNDS`, `phaseBudgetsMs`, `parseConfig`, `buildConfig`.
6. `docs/MAINTENANCE.md` ("The Agree guard"), `extension/test/run.sh`.

Rules for the build session:

- Ask the owner for decision D1 before you write code. Every other decision below is made.
- Do not click anything on the real console. The cloud session cannot sign in. All tests run on fixtures (see "Test plan").
- Do not change `manifest.json` permissions (see "Release").
- Keep the settings file at `schema: 1` (see D3).

## Summary

Some projects enable a model when you click **Enable** on the model page: no questionnaire, no Agreements page. Phase 0 run 1 (below) saw this on `claude-haiku-4-5`, a model that needed the questionnaire in October. So whether a click enables the model depends on the project, the billing account, the organization or a console change. The extension cannot know it before the click.

Today the extension treats that outcome as a failure. `A.handleModelPage` (`actions.js:421-428`) waits `nav_ms` for the route to leave the model page, then throws "Enable was clicked but the questionnaire did not open". The job ends `failed`, but the model is enabled.

Two changes follow:

1. **Detection.** After the Enable click the handler waits for the first of: the route leaves the model page (the current flow), or the model page shows the enabled state (the new flow, job `done`).
2. **Safety.** Every Enable click can now enable a model and bill the project. Enable gets the protection Agree has: one guarded click per job, recorded before the click, refused in a dry run (unless D1 says otherwise), and remembered across runs.

### Risk in the released 0.9.0, today

In a project like the one in run 1, a 0.9.0 dry run clicks Enable (`actions.js:419`). The click enables the model. The job ends `failed` ("the questionnaire did not open"), which hides that the model is now enabled. Until 0.10.0 ships, the owner does not run dry runs on projects where this can happen. The README and the store listing get a note in 0.10.0's changelog.

## Evidence: Phase 0 run 1 (2026-11-30)

Captured with `scripts/phase0/capture_enable.snippet.js` (v1) in the owner's Chrome. Model `claude-haiku-4-5`, one project (redacted). The owner clicked Enable by hand.

| t (s from start) | What the page showed |
|---|---|
| 0 | `vertex-ai-request-access-button` present. The snippet v1 did not find the call-to-action stack, so the Enable text and the text near it were not recorded. |
| (click; v1 did not record the time) | |
| 39 | Snackbar: "Enabling model, it may take a few seconds." |
| 44 | Snackbar gone. |
| 47 | `vertex-ai-request-access-button` gone, `vertex-ai-open-generation-ai-studio-button` present. Snackbar: "The model is enabled successfully." |
| 59 | The stack renders its labels: "Open in studio", "Open notebook", "View code". |

Findings:

- F1. The click enabled the model with no questionnaire, no Agreements page, no dialog, no URL change and no reload. No "Enabled" chip and no "Enable APIs" dialog showed.
- F2. In October `claude-haiku-4-5` needed the questionnaire (`docs/dom-map.md`, runs 185228 to 190153). "No form" is not a fixed property of the model. A per-model flag cannot be the safety rule.
- F3. Success signals: the swap from the request-access wrapper to the Studio wrapper, about 8 s after the first snackbar, and the snackbar "The model is enabled successfully." (it does not name the model). The swap is what `S.model.isAlreadyEnabled()` already detects by tag (`selectors.js:160-161`).
- F4. The Studio link text is now "Open in studio", not "Open in Agent Studio". The tag check comes first and works. The text fallback (`selectors.js:166`) and the Python reference (`python/mgclick/flow.py:118`) no longer match.
- F5. Before the click, the stack element was not found around the Enable wrapper (or sat where v1 did not look). Locators for the Enable button must not depend on the stack. `S.model.enableButton()` already looks inside `vertex-ai-request-access-button` first.

Not known, and not needed to build (the design is safe without them): the click-to-success time (somewhere under 47 s; about 8 s from the first snackbar), any text near Enable before the click, the shape of a refusal on this path (billing, permission, org policy), and whether a reload during the enable leaves a half state. The optional run 2 ("Phase 0, optional run 2") records the first two. The timeout and the `unverified` result cover the rest.

## Decisions

**D1 (owner, answered 2026-12-01: option 1): what a dry run does at Enable.**

| Option | Dry run at Enable | Effect |
|---|---|---|
| 1 (recommended) | Never clicks Enable. The job ends `dry-run` on the model page with "dry run: stopped before Enable; in some projects the Enable click enables the model". | Keeps the promise "a dry run enables nothing". A dry run no longer tests the questionnaire fill. |
| 2 | Option 1 by default, plus a per-run box in the popup: "Dry run may click Enable (in some projects this enables the model)". The box works like "Include pairs already done": unchecked on every popup open, spent by Start, never stored, never exported or imported. Ticked: the dry run clicks Enable through the guard and continues to the questionnaire as today. If the click enables the model, the job ends `unverified` with "DRY RUN: the Enable click enabled the model" and the run stops (`stopAfter`). | Keeps the questionnaire test as an explicit, per-run choice. |
| 3 (not recommended) | Clicks Enable as today; only the result is reported correctly. | A dry run enables models. |

The rest of this plan is written for option 2; option 1 is option 2 without the box.

**D2: no new job status.** The results use the existing statuses so that old run logs, the Runs page, the popup table and the summary counts work unchanged, and a downgrade to 0.9.0 still renders every record:

| Outcome | Status | Message starts with |
|---|---|---|
| Full run, Enable clicked, enabled state seen | `done` | `enabled: Enable clicked and the enabled state seen on the model page (no questionnaire)` |
| Full run, Enable clicked, nothing within `enable_confirm_ms` | `unverified` | `Enable clicked but neither the questionnaire nor the enabled state appeared` |
| Dry run, stopped before Enable | `dry-run` | `dry run: stopped before Enable` |
| Dry run with the D1 box, the click enabled the model | `unverified` | `DRY RUN: the Enable click enabled the model` |
| A refusal shown on the model page after the click | `failed` | `Enable refused by the console:` (a new prefix, see D5) |

The README's status table gains the second meaning of each status.

**D3: the settings file stays `schema: 1`.** `parseConfig` (`constants.js:464`) refuses a schema above its own (`schema must be an integer from 1 to 1`), so a schema 2 file from 0.10.0 would not import into 0.9.0 and would break a downgrade. Every addition is optional and additive. Unknown keys already give a notice, not an error, in 0.9.0.

**D4: record field names.**

- `enableClicked` (boolean): set by the guard before **every** Enable click, whether or not the click can commit. Its purpose is re-entry: a handler that sees it never skips and never clicks again (review finding 2).
- `enableCommitted` (boolean): set when the click enabled the model or may have (the enabled state appeared after the click, or the post-click wait ended without the questionnaire). It joins `agreeClicked` and `purchaseObserved` as "a possible purchase on record".

Both go into `MGC.JOB_UPDATE_FIELDS`. A job record without them (every 0.9.0 record) reads as `false`.

**D5: a second refusal prefix.** `REFUSED_PREFIX` (`service-worker.js:327`) reads "Agree refused by the console". Add `ENABLE_REFUSED_PREFIX = "Enable refused by the console"` and handle it at every `startsWith(REFUSED_PREFIX)` (today `service-worker.js:556`), so a refused enable leaves the pair out of the purchased-pairs memory as a refused Agree does.

**D6: a new phase `PHASE.MODEL_ENABLE`** (`"model_enable"`), set just before the guarded click. The watchdog is re-armed on every phase change, so the post-click wait gets its own budget instead of being added to the model page's retries (review finding 6). `setPhaseUnsafe` rejects unknown phases (`service-worker.js:591-593`): add it there. A 0.9.0 worker never sees this phase, because the worker and the content scripts update together.

**D7: a model slug not in `models.json`** (the popup's extra field) gets the same treatment as every model. Nothing in the design depends on a per-model flag.

**D8: precedence of the consent blocker.** The existing blockers (`S.blockers.consent`, `S.blockers.permission`) run first and are unchanged: a consent checkbox, an accept banner (Fable 5.1 addendum) or a permission error fails the job before any Enable click, as today. `requiresManualConsent` models stay excluded from "latest". The new path only starts once Enable is visible, enabled and not blocked.

## Design

### The model page handler

`A.handleModelPage` keeps its first part (URL slug check, waiting for Enable or the enabled state with the two-poll hold, the "Enable APIs" dialog, the disabled-Enable consent check). Changes:

1. **Re-entry first.** Read the job from storage (`ctx.refresh()`). If `enableClicked` is on record: never click. The enabled state means `done` (with `enableCommitted` recorded); an Enable button or anything else means `unverified` ("Enable was already clicked for this job; …; check manually"). This replaces the "already enabled, skipped" judgment for that job, so a reload after the click can never produce a false `skipped` (review finding 2).
2. **Dry run.** If the run is a dry run and the D1 box was not ticked for this run: return `dry-run` before the click. Read the box from the run record (`KEYS.RUN`, a new optional field `dryEnableAllowed`, written by the worker at Start), never from the content script's memory.
3. **Step-by-step.** If on, a new confirmation step `K.CONFIRM_STEP.ENABLE` before the click (label in `CONFIRM_STEP_LABEL`; add it to the worker's step check as well). The summary text: "Continue clicks Enable. In some projects this enables `<model>` for `<project>` at once, with no questionnaire; the project can be billed for its use." The user's own Enable click is watched with a capture-phase listener on the node (as `S.agreements.onAgreeActivation`) and judged by the same wait.
4. **The click** goes through `A.clickEnableGuarded` (below). It is the only code that clicks the model page's Enable.
5. **The wait after the click** (`enable_confirm_ms`, default 90000, bounds 10000-600000), polled every `URL_POLL_MS`, ends on the first of:
   - the route leaves the model page: return `null`, the questionnaire flow continues as today;
   - `S.model.isAlreadyEnabled()` holds for `K.enabledConfirmMs()`: record `enableCommitted`, return `done` (full run) or the dry-run `unverified` with `stopAfter` (D1 box);
   - the success snackbar `S.model.enableSuccessSnackbar()` (text "The model is enabled successfully.", matched by trimmed lower-case prefix "the model is enabled"): record `enableCommitted` and keep waiting up to 10 s more for the wrapper swap; return `done` either way (the snackbar is authoritative, as the success dialog is after Agree);
   - a refusal dialog (reuse `S.agreements.failureDialogs()` if it matches; any new dialog that is not the "Enable APIs" one is logged): `failed` with `ENABLE_REFUSED_PREFIX` only for the recorded refusal shape, else keep waiting, as after Agree;
   - a blocker: `failed` (the click happened, so record `enableCommitted` first and report `unverified` instead if the enabled state or the snackbar was seen);
   - the timeout: record `enableCommitted`, return `unverified`.
6. **Every exit after the click is a returned result or a `FatalError`.** No `TimeoutError` or other retryable error may leave the handler after the click, because the loop retries a page up to three times (`main.js:385-390`) (review finding 7). Wrap the post-click part in a `try` that converts any error into `unverified`.

### `A.clickEnableGuarded(ctx, opts)`

Modelled on `clickAgreeGuarded`; every condition is read again from storage and the page right before the click:

- a run is in progress, not stopping, and is this job's run;
- full run: `run.live === true` and `settings.live_mode === true` now; dry run: `run.dryEnableAllowed === true` (D1 box);
- the job is the current job, in phase `model_enable`, and `enableClicked` is not on record (storage flag and the content script's own memory);
- `S.urlModelSlug()` is the job's model and `S.urlProject()` is the job's project;
- no console dialog is open; no blocker (`A.blockerResult()`);
- step-by-step on: a trusted Continue for `CONFIRM_STEP.ENABLE` recorded within `CONTINUE_MAX_AGE_MS`; `opts.refuse` once the user's own Enable click was seen;
- the button is `S.model.enableButton()`, visible, enabled, trimmed text exactly "Enable", not inside a dialog.

Record `enableClicked: true`, check everything again, require the same node, then click. A refusal after the record undoes it (as the Agree guard does).

### The run loop (`content/main.js`)

- `onRecord` (`main.js:261`) adds `enableCommitted`. `onRecordWords` gets a third wording: "the Enable click may have enabled the model".
- The early `unverified` exit for "on record and not on the Agreements page" (`main.js:314-316`) must not fire on the model page for an `enableClicked` job: let the model handler run its re-entry rule there (review finding 3). On any other page the exit stays.
- The badge plan line (`main.js:188`): "click Enable (guarded: may enable the model at once), then the questionnaire or the enabled state". Dry run without the box: "stop before Enable (dry run)".

### The worker (`background/service-worker.js`)

- `purchaseOnRecord` (`:330`) adds `enableCommitted`. Review every caller and its wording: job result (`:549`), stop (`:665`), recover (`:757`), watchdog (`:935`), `updateJob` undo branch (`:647-648`: an undo only removes the pair when no other purchase flag is on record) (review finding 8).
- At Start: write `run.dryEnableAllowed` from the popup's per-run box (D1 option 2). Never persist the box anywhere else.
- `setPhaseUnsafe`: accept `model_enable` and `CONFIRM_STEP.ENABLE`.
- The cross-run guard counts `done` already; `unverified` with `enableCommitted` joins `PURCHASED_PAIRS` like an `unverified` Agree.

### Timing (`common/constants.js`)

- `TIMING_KEYS.enable_confirm_ms = ["TIMEOUTS", "ENABLE_CONFIRM"]`, `TIMING_BOUNDS` `[10000, 600000]`, default 90000.
- `phaseBudgetsMs`: `model_enable` = `enable_confirm_ms` + 10 s (snackbar grace) + one step-by-step wait does not count (the watchdog pauses in `awaiting_confirmation`).
- The watchdog check (`constants.js:281-300`) must hold at the defaults: `model_enable` (100 s) plus the "Enable APIs" dialog wait (120 s) is far under 10 min. Do not add `enable_confirm_ms` to the `model` phase budget.
- Stored timing from 0.9.0 has no `enable_confirm_ms`: `timingFrom` fills the default. A stored `watchdog_min` that is smaller than a new budget: the worker uses `max(stored watchdog, longest budget + api_dialog_close + 1 min)` at runtime and logs it once per run, instead of refusing to start.

### Popup and options

- D1 option 2: the per-run box, under the "Include pairs already done or skipped" box, shown only in dry-run mode. Start in a dry run with the box ticked asks once: "This dry run may enable models in some projects. Continue?"
- Full-run Start confirmation: one more line, "In some projects the Enable click enables the model at once."
- Options page, Advanced: the `enable_confirm_ms` field (it appears in the timing list automatically through `TIMING_KEYS`).
- No change to the questionnaire fields.

### Selectors (`content/selectors.js`)

- `S.model.enableSuccessSnackbar()`: a visible `mat-snack-bar-container` (or `[role="alert"]`) whose trimmed lower-case text starts with "the model is enabled". The "Enabling model, it may take a few seconds." snackbar is logged when first seen (it marks the click as accepted) but is not success.
- `S.model.isAlreadyEnabled()`: keep the tag check first. Update the text fallback to accept both "Open in studio" and "Open in Agent Studio" (case-insensitive) (F4).
- `S.model.onEnableActivation(cb)`: a capture-phase trusted-click listener on the Enable node, for step-by-step.
- `D.click` refuses text with "agree" (`dom.js:167`); Enable is not affected.

### The Python reference

`python/mgclick/flow.py:118`: accept "Open in studio" as well. Optional: `recon.py --stop-before-enable`. `recon.py` must not be run on a project where Enable may commit (it clicks Enable in step 02 and then prints "THE MODEL HAS NOT BEEN ENABLED", which can be false). Add a warning to `python/README.md`.

## Backward compatibility (required)

The owner moves from 0.9.0 to 0.10.0 by a store update, or by a fresh ZIP install plus a settings import. Each item below is a test case in "Test plan, layer 6".

| What | Rule |
|---|---|
| Settings file exported by 0.9.0 (`app`, `schema: 1`, `settings`, `popup`, `timing`, `runs_keep`) | Imports into 0.10.0 with no error and no notice. Missing `timing.enable_confirm_ms` keeps the default. |
| Settings file exported by 0.10.0 | Still `schema: 1`. Imports into 0.9.0 with only a notice ("timing.enable_confirm_ms is not a known key"), so a downgrade works. |
| The D1 box | Never exported, never imported (add it to `NEVER_IMPORTED` under the names `dry_enable_allowed` and `dryEnableAllowed`), never stored outside the run record. An imported file can never let a dry run click Enable. |
| The timing-only file (the old Advanced format) | Unchanged; accepts the new key. |
| `chrome.storage.local` after a store update (same extension id) | `settings`, `timing`, `runs_keep`, `popup_state` and `purchased_pairs` are read as they are; no migration step. Missing new keys mean their defaults. The popup's once-per-upgrade reset clears the ticked models once (`popup.js:541-552`, existing behavior); the release notes say so. |
| A run in progress during the update | The worker restarts; the existing "extension reloaded" path ends the run `stopped`. Jobs from 0.9.0 lack `enableClicked`/`enableCommitted`: read as `false`. |
| Run logs (IndexedDB, `common/runlog.js`, `DB_VERSION = 2`) | No schema change: keep `DB_VERSION = 2`. New information is log text and additive job fields. The Runs page renders 0.9.0 runs and 0.10.0 runs; a 0.10.0 run opened by 0.9.0 after a downgrade renders too (same statuses, D2). |
| `PURCHASED_PAIRS` | Same format (`"project/model"`, lower-case). Pairs from 0.9.0 keep counting. |
| Deep links (`v=1`) | Unchanged. |
| A ZIP install next to, or instead of, the store install | A different extension id has its own `chrome.storage.local` and its own IndexedDB. Settings move only through export and import. Run logs and the purchased-pairs memory do **not** move. Say this in the release notes and in `extension/README.md`: before a run on the ZIP install, tick only pairs not already done, or export the old install's run logs first (the Runs page download). |
| Manifest | Same permissions (`storage`, `alarms`, host `https://console.cloud.google.com/*`) and `minimum_chrome_version` 116. A new permission would disable the store update until the user accepts it. |

## Release

- Version `0.10.0` in `extension/manifest.json`. `CHANGELOG.md` entry with: the new path, the D1 behavior, the 0.9.0 risk note, the ZIP-install storage note, "Open in studio".
- `store/RELEASE-NOTES-TO-PASTE.md`, `store/LISTING.md` (the reviewer steps at lines 35, 40, 185-186 say the run clicks Enable and that Agree is the only commitment), `README.md` (lines 28, 41, 53-56, 98, 102, 136, 138: the badge text, "dry run ends on the Agreements page", the status table, "Nothing is ... enabled", the Safety list), `extension/README.md`, `PRIVACY.md` (check only: no data change).
- The release workflow builds the ZIP on a tag push (`.github/workflows/release.yml`). Pushing a tag and uploading to the store are the owner's steps (`store/CHECKLIST.md`). The build session prepares everything and stops before the tag.
- Store review can take days. The owner's test does not wait for it: the ZIP path plus the settings import is the fallback.

## Test plan (cloud session; no console sign-in)

### Layer 1: unit tests, jsdom (`extension/test/*.cjs`)

New file `extension/test/enable-no-form.cjs`. Fixtures are hand-made from run 1's structure (no recon dump needed, so nothing skips): a model page with `vertex-ai-request-access-button` and no stack; after the click, a script shows the "Enabling model" snackbar, then swaps in `vai-model-garden-call-to-action-button-stack > div > vertex-ai-open-generation-ai-studio-button > a` "Open in studio" and the success snackbar.

Cases:

1. Plain flow: full run, the click opens the questionnaire route; the flow continues; `enableClicked` recorded, `enableCommitted` not.
2. No-form, full run: one guarded click; `done`; `enableCommitted` recorded.
3. Success snackbar before the swap: `done`.
4. The enabled state flickers for one poll: no `done` until it holds.
5. Nothing until `enable_confirm_ms`: `unverified`, never `failed`, never a retry, never a second click.
6. A non-timeout error thrown inside the post-click wait: `unverified`, no retry.
7. Dry run without the box: no click; `dry-run`.
8. Dry run with the box: one click; no-form → `unverified` "DRY RUN: …", `stopAfter`; questionnaire route → continues to the Agreements page and stops there as today.
9. Re-entry with `enableClicked` on record (a new document after a reload): no click; enabled page → `done`; Enable visible → `unverified`; never `skipped`.
10. Re-entry after the "Enable APIs" dialog cleared the `handled` keys (`main.js:282-285`): no second click.
11. Guard refusals, one each: dry run without the box, `live_mode` switched off after Start, another project in the URL, another model in the URL, a dialog open, a blocker present, the button disabled, the node replaced between the checks, a Stop during the record round trip (record undone).
12. Step-by-step: no click without a trusted Continue; a synthetic click is ignored; the user's own Enable click is judged and the extension does not click.
13. Consent precedence (D8): the Fable addendum fixture still fails before any click.
14. `isAlreadyEnabled()` text fallback: "Open in studio" and "Open in Agent Studio".

### Layer 2: worker harness (`extension/test/worker-harness.mjs`)

- `enableCommitted` on an `unverified` job puts the pair into `PURCHASED_PAIRS`; the next run leaves it out.
- `ENABLE_REFUSED_PREFIX` keeps the pair out.
- Phase `model_enable` is accepted and arms the watchdog with its own budget; a stored small `watchdog_min` is raised at runtime and logged.
- `run.dryEnableAllowed` is written at Start only from the per-run box and is absent otherwise.

### Layer 3: UI pages (`extension/test/ui-pages.cjs`)

- The D1 box: unchecked on every open, shown only in dry-run mode, spent by Start, the extra confirmation.
- The full-run confirmation line. The `enable_confirm_ms` field.

### Layer 4: mocked end-to-end in Chromium (new, `extension/test/e2e-mock.mjs`)

Feasibility checked on 2026-11-30: Playwright's Chromium loads the unpacked extension (`launchPersistentContext` with `--load-extension` and `--disable-extensions-except`, headless, full Chromium build, not the headless shell), the service worker starts, and `context.route('https://console.cloud.google.com/**')` serves fixture pages at the real console address, so the content scripts run unchanged. Read `chrome.storage.local` through the service worker (`serviceWorker.evaluate`); the content scripts' isolated world is not reachable from `page.evaluate`.

Serve three fixture routes (model page, questionnaire, Agreements page). The fixture script counts Enable and Agree clicks. Drive the real popup page (`popup/popup.html?tab=1`), press Start, and assert job statuses, click counts and no error line in the run log. Runs: dry run with and without the D1 box, full run with step-by-step off and on, over two projects and three model behaviors (plain, no-form, already enabled). Set short timings through the options import so the run takes seconds. This layer proves wiring only: real timers, route changes, the worker's tab handling and the watchdog. It does not prove the real console's DOM or timing.

### Layer 5: static checks (`extension/test/run.sh`)

- Every model-page Enable click goes through one function, `A.clickEnableGuarded`; it calls one click primitive (`D.enableClick`), defined once in `dom.js` and called once. Count both, like the `unguardedClick` check.
- Print the md5 of `clickEnableGuarded` against a second baseline line in `docs/MAINTENANCE.md` ("enable guard md5 baseline: …"). Make a mismatch of either baseline **fail** the run (today it only prints, `run.sh:35-36`), and read each baseline by its own label (today the sed takes the first match, `run.sh:34`).
- Add `enable-no-form.cjs` and `e2e-mock.mjs` to the explicit test list (`run.sh:45`), and the `models-json.cjs` lint to the release workflow's strict pass (`docs/BACKLOG.md`).

### Layer 6: backward compatibility

- A fixture settings file exported by 0.9.0 (create it from `MGC.buildConfig` at commit 9843257 and commit it under `extension/test/fixtures/`) imports into 0.10.0 with no error and no notice.
- A 0.10.0 export parsed by the 0.9.0 `parseConfig` (load `constants.js` from `git show 9843257:extension/common/constants.js` in the test) gives `ok: true` and one notice for `timing.enable_confirm_ms`.
- A file with `dry_enable_allowed: true` anywhere: never applied; a notice.
- A 0.9.0 job record (no new fields) in the queue: the loop, the worker and the Runs page handle it.
- The run log store: a v2 database written by 0.9.0 code (the fake IndexedDB, `test/lib/fake-idb.cjs`) opens in 0.10.0 without an upgrade, and its runs render on the Runs page.

### Layer 7: review

`sh extension/test/run.sh` with zero skips for the new files. A code review of the diff, with one pass on the two guards alone: every path to a model-page Enable click goes through `clickEnableGuarded`, and a dry run without the box cannot reach it.

## Owner verification on the real console (after the release)

On the installed 0.10.0 (store update, or ZIP plus the settings import):

1. Options page: import the 0.9.0 settings file; check the questionnaire values, the timing and "Runs to keep".
2. Runs page: the 0.9.0 runs are there (store update only; a ZIP install starts empty).
3. Dry run, D1 box unticked, on a project with a model not enabled: the job ends `dry-run` "stopped before Enable"; the model is still not enabled.
4. Full run, step-by-step on, one model in a project like run 1's: `done`; the model page shows the Studio button.
5. The same full run again: the pair is left out.
6. If a project with the questionnaire flow is available: a full run there still ends `done` through the Agreements page.

## Phase 0, optional run 2 (owner, any time before step 4 above)

Not needed to build. It records the text near Enable before the click and the click time, which can refine the step-by-step text and the default `enable_confirm_ms`. Use `scripts/phase0/capture_enable.snippet.js` (v2) on a model that is not enabled yet, in the same project as run 1 and, if possible, in a project where no Anthropic model was ever enabled. Steps: `scripts/phase0/README.md`.

## Files that change

| File | Change |
|---|---|
| `extension/content/actions.js` | `handleModelPage` (re-entry, dry-run stop, step-by-step, post-click wait), `clickEnableGuarded` |
| `extension/content/selectors.js` | `enableSuccessSnackbar`, `onEnableActivation`, the "Open in studio" fallback |
| `extension/content/dom.js` | `D.enableClick` (the single click primitive for Enable) |
| `extension/content/main.js` | `onRecord`, the model-page re-entry exception, badge text |
| `extension/common/constants.js` | `PHASE.MODEL_ENABLE`, `CONFIRM_STEP.ENABLE` and label, `JOB_UPDATE_FIELDS`, `TIMING_KEYS`/`TIMING_BOUNDS`/defaults, `phaseBudgetsMs`, `NEVER_IMPORTED` |
| `extension/background/service-worker.js` | `purchaseOnRecord` and its callers, `ENABLE_REFUSED_PREFIX`, `run.dryEnableAllowed`, phase and step checks, runtime watchdog floor |
| `extension/popup/popup.*`, `extension/options/*` | the D1 box and confirmations, the timing field |
| `extension/runs/runs.js` | only if a message needs a new label; no new status |
| `extension/test/*` | layers 1-6 |
| `python/mgclick/flow.py`, `python/README.md` | "Open in studio"; the `recon.py` warning |
| `docs/dom-map.md` | a section "Conditional: Enable without the questionnaire" from run 1 |
| `docs/MAINTENANCE.md` | the Enable guard, its md5 baseline, re-baselined Agree guard if touched |
| `README.md`, `extension/README.md`, `store/*`, `CHANGELOG.md`, `docs/BACKLOG.md` | see "Release" |

## Review findings and where they are handled

| # | Finding (separate review, 2026-11-30) | Handled in |
|---|---|---|
| 1 | `recon.py` clicks Enable; `--after-enable-dumps` did not exist | Phase 0 now uses the DevTools snippet; `recon.py` warning (Design, Python reference) |
| 2 | False `skipped` after a reload when the click is not on record | D4 `enableClicked` on every click; handler step 1 |
| 3 | `onRecord` exit makes model-page re-entry unreachable | Design, the run loop |
| 4 | Dry run can enable a model and report `done` | D1; D2 dry-run row; handler step 2 |
| 5 | How the content script learns a per-model flag | Removed: no per-model flag (F2, D7); the D1 box travels in `run.dryEnableAllowed` |
| 6 | New timeout breaks the watchdog check | D6; Timing |
| 7 | Retryable errors after the click | Handler step 6; tests 5-6 |
| 8 | Field naming; `purchaseOnRecord` callers; undo branch | D4; Design, the worker |
| 9 | `REFUSED_PREFIX` location and wording; models.json validation location | D5; per-model flag removed |
| 10 | Consent blocker precedence; `D.click` "agree" rule | D8; Selectors |
| 11 | `run.sh` guard check not concrete; md5 mismatch does not fail | Layer 5 |
| 12 | Mocked end-to-end proves wiring only | Layer 4 says so; the owner verification covers the real console |
| 13 | Doc lines that become false | Release |

## Risks

- A wrong success signal reports `done` for a model that is not enabled. Mitigation: the tag swap with the two-poll hold, or the exact success snackbar; the owner verification, step 4.
- The console changes the flow per region, account or time. Mitigation: every unclear outcome after a click ends `unverified`, never `failed`, and the pair is left out of later runs.
- A ZIP install loses the purchased-pairs memory and the run logs of the store install. Mitigation: release notes and README; the cross-run guard rebuilds from the new install's runs; the model page's enabled state still skips enabled pairs.
- The D1 box (option 2) is ticked by mistake. Mitigation: unchecked on every popup open, an extra confirmation at Start, never imported, and the run stops at the first model that was enabled.

## Open questions (owner; none blocks the build except D1)

1. D1: option 1, 2 or 3.
2. Can an enabled model be disabled again in the console? If not, every real-console test uses up one project and model pair.
3. Did run 1's project enable any Anthropic model through the questionnaire before? (Helps explain F2; not needed for the design.)

## Build notes (2026-12-01)

Built with D1 = option 1: a dry run never clicks Enable. So the parts of this plan that exist only for option 2 were not built: the popup box, `run.dryEnableAllowed`, the `NEVER_IMPORTED` names and the "DRY RUN: the Enable click enabled the model" result. A dry run with step-by-step on shows no panel at Enable; it ends `dry-run` at once.

Where the build differs from the plan, and why:

1. **A pending Enable outcome counts as a possible purchase.** The plan sets `enableCommitted` only from the content script. A Stop, the watchdog or a failed result that arrives while the job waits after its click (phase `model_enable`, `enableClicked` on record) would then end the job `stopped` or `failed` and forget the pair. The worker now commits the pending click in those cases (`K.enablePending`, `commitPendingEnable`) and ends the job `unverified`.
2. **The run records keep the new fields.** `RL.RESULT_FIELDS` (`common/runlog.js`) is a whitelist; without `enableClicked`, `enableClickedByUser` and `enableCommitted` in it, the cross-run guard could not see an enabled pair in the run records. No schema change: `DB_VERSION` stays 2.
3. **The Enable guard also undoes its record on a changed node and on a Stop during the record round trip.** The Agree guard does not (its comment explains why); for Enable, a record left behind would count as a pending outcome.
4. **A blocker after the click ends the job `unverified`**, never `failed`: the click happened, and nothing proves it did not enable the model.
5. **`D.click` refuses any element inside `vertex-ai-request-access-button`**, so `D.enableClick` (called only from `clickEnableGuarded`) is the only way to that button.
6. **Layer 4 (`e2e-mock.mjs`) uses a local HTTPS server**, mapped to `console.cloud.google.com` with Chromium's `--host-resolver-rules`, not `context.route()`. `context.route()` does not see the first load of a tab that the extension creates; that load went to the network (the real console, through the session proxy). The fixture questionnaire is a stub: the e2e run proves that the plain flow reaches the questionnaire route; the fill and the Agreements page are proven by the jsdom suites (BACKLOG entry). The release workflow does not run this file (no browser there); `run.sh` runs it and it skips without Playwright, Chromium or openssl.
7. **Layer 6 reads a committed snapshot** of the 0.9.0 `constants.js` and `runlog.js` (`extension/test/fixtures/v0.9.0/`) instead of `git show`, so the test also runs in a shallow clone. For 1.1.0 the snapshot moved to 1.0.0 (`extension/test/fixtures/v1.0.0/`), the version that users have installed.
8. **Resolved 2026-12-03: released as 1.1.0 on top of the 1.0.0 line.** Original note: The repository has a published GitHub release **v1.0.0** (2026-10-29), built from branch `claude/sharp-volta-r0t5ep`, which `main` does not contain. This build follows the plan (`main` at 0.9.0, version 0.10.0). If 1.0.0 is on the Chrome Web Store or installed anywhere, 0.10.0 is a lower version: the store refuses it and Chrome does not update to it. Decide before the tag: release this as 0.10.0 from `main`, or port it onto the 1.0.0 line as a higher version.
9. Screenshot `store/screenshots/04-dry-run-agreements.png` shows the 0.9.0 dry run's stop point (the Agreements page). The README now says so; retake or drop it before the next store upload.

