# Scoping 04: models that are enabled by the Enable click alone (no questionnaire)

Date: 2026-11-30. Repository state: `main` at 9843257 (0.9.0).
Status: plan, not built. Phase 0 needs the owner's signed-in browser.

## Summary

Some model pages enable the model when you click **Enable**. The console opens no questionnaire and no Agreements page. Today the extension treats that as a failure: `A.handleModelPage` (`extension/content/actions.js:421-428`) waits `nav_ms` for a route change away from the model page and then throws the fatal error "Enable was clicked but the questionnaire did not open". The job ends `failed`, although the model may now be enabled.

The change makes that outcome a supported path. After the Enable click, the handler waits for one of two results: the route leaves the model page (the current flow), or the model page shows the enabled state (the new flow). The new flow ends the job `done`.

The change is not only a new wait. It moves the point of commitment. Today the Enable click is harmless, because it only opens a form, and the dry run clicks it. On a no-form model the Enable click is the commitment: it accepts the terms and can bill the project. So the Enable click on such a model must get the same protection as Agree: no click in a dry run, one guarded click per job in a full run, a record before the click, and the cross-run guard against a repeat.

## What we do not know yet (Phase 0 answers it)

No recon dump of a no-form Enable exists. `docs/dom-map.md` records the questionnaire flow, the already-enabled state (runs 190410, 190511) and the Fable 5.1 consent banner only. Each question below changes the build:

| # | Question | Why it matters |
|---|---|---|
| Q1 | After the click, what does the page show, and in what order? A spinner on the button, a snackbar ("Model enabled"), a dialog, a confirm dialog that asks again, or only the swap from `vertex-ai-request-access-button` to `vertex-ai-open-generation-ai-studio-button`? | Defines the success detector and the failure detector. |
| Q2 | How long until the enabled state shows? The Agree flow measured more than 30 s of lag between the success dialog and the model page (`docs/dom-map.md:750`). | Sets the new timeout and the watchdog budget. |
| Q3 | Is "no form" a property of the model (always the same for a slug) or of the project, the billing account or the organization (for example, the questionnaire was filled once before)? | Decides if the extension can know before the click. See "The dry-run problem". |
| Q4 | Does the model page show any sign before the click that Enable commits? For example, a terms line under the button ("By clicking Enable you agree to ..."), a different button label, or a different wrapper component. | A pre-click sign lets a dry run stop before the click. |
| Q5 | Is a Marketplace purchase made, and does the billing refusal ("Action Required: Choose Different Billing Account") appear here too? | Decides if the failure dialog detector of the Agreements page (`S.agreements.failureDialogs`) is reused on the model page. |
| Q6 | Does the "Enable APIs" dialog still appear first on a project without the Agent Platform API? | The current pre-action step must still run before the click. |
| Q7 | Does a reload during the enable leave the model half-enabled, or show Enable again? | Decides what a retry after an error does. |

### Phase 0 results, run 1 (2026-11-30)

Captured with `scripts/phase0/capture_enable.snippet.js` (v1) in the owner's Chrome. Model `claude-haiku-4-5`, one project (redacted). The owner clicked Enable by hand.

| t (s from start) | What the page showed |
|---|---|
| 0 | `vertex-ai-request-access-button` present. The snippet v1 did not find the call-to-action stack, so the Enable button text and the text near it were not recorded. |
| (click, time not recorded by v1) | |
| 39 | Snackbar: "Enabling model, it may take a few seconds." |
| 44 | Snackbar gone. |
| 47 | `vertex-ai-request-access-button` gone, `vertex-ai-open-generation-ai-studio-button` present. Snackbar: "The model is enabled successfully." |
| 59 | The stack renders its labels: "Open in studio", "Open notebook", "View code". |

Findings:

- F1. The Enable click enabled the model with no questionnaire, no Agreements page, no dialog and no URL change. No "Enabled" chip and no "Enable APIs" dialog showed (Q1, Q5, Q6 for this project).
- F2. The model is `claude-haiku-4-5`. In October that model needed the questionnaire (`docs/dom-map.md`, runs 185228 to 190153). So "no form" is not a fixed property of the model. It depends on the project, the billing account, the organization, or a console change since October (Q3, still open). Design A (a flag per model) alone cannot be safe.
- F3. Success signals: the snackbar "The model is enabled successfully." (it does not name the model) and the swap from the request-access wrapper to the Studio wrapper, about 8 s after the first snackbar. The swap is what `S.model.isAlreadyEnabled()` already detects by tag (`extension/content/selectors.js:160-161`).
- F4. The Studio link text is now "Open in studio", not "Open in Agent Studio". The extension's tag check comes first and still works. Its text fallback (`selectors.js:166`) and the Python reference (`python/mgclick/flow.py:118`) no longer match.
- F5. The stack element is not around the Enable wrapper before the click, or it sits in a zone the snippet v1 skipped. The snippet v2 finds the area from the wrapper and records the tag chain.
- F6. **Risk in the released 0.9.0, today:** in a project that behaves like this one, a dry run clicks Enable (`actions.js:419`), and that click enables the model. The job then ends `failed` ("the questionnaire did not open"), so the log hides that the model is now enabled. Until a fix ships, do not run a dry run on a project where a model may enable without the form.

Still open after run 1: Q2 (the click time; v2 records it), Q3, Q4 (the text near Enable before the click; v2 records it), Q7.

### Phase 0 procedure (the owner runs it, in a signed-in browser)

The cloud environment cannot sign in to the Google Cloud console. Phase 0 needs your machine and a throwaway project with billing that permits Marketplace purchases.

1. Pick one model and one project where the model shows the no-form behavior.
2. Run `python/scripts/recon.py` for that pair. It saves `page.html`, `forms.json`, `screenshot.png` and `url.txt` per step. Stop it before the Enable click.
3. Save the model page HTML before the click (step `01-model-page`). This answers Q4.
4. Click Enable by hand. Save the page HTML every second for 60 s (a small addition to `recon.py`: `--after-enable-dumps 60`). This answers Q1, Q2 and Q5.
5. Repeat the same model in a second, fresh project, and in a project of another billing account. This answers Q3.
6. Commit nothing from `python/recon/` (it is gitignored). Send the dumps, or the trimmed HTML of the call-to-action stack, the dialogs and the snackbar container.

Phase 1 starts only when Q1 to Q4 have answers. Phase 0 adds a section "Conditional: Enable without the questionnaire" to `docs/dom-map.md` with the minimal HTML and the timings.

## The dry-run problem

The README promises: "In dry-run mode the extension never clicks Agree" and "Nothing is approved, purchased or enabled". A dry run clicks Enable today. On a no-form model that click enables the model, so the promise breaks. The plan keeps the promise. The answer to Q3 and Q4 picks one of three designs:

| Design | When it applies | Dry run | Full run |
|---|---|---|---|
| A. Model flag | Q3: "no form" is a property of the model | `models.json` carries `enablesWithoutForm: true`. The dry run stops before the click and ends the job `dry-run` with the message "dry run: this model is enabled by the Enable click; Enable was not clicked". | The guarded Enable click. |
| B. Pre-click sign on the page | Q4: the page shows a sign before the click | The model handler reads the sign. If the sign shows, the dry run stops before the click, as in A. | The guarded Enable click. |
| C. No sign, project-dependent | Q3 and Q4 both say no | The extension cannot know before the click. A dry run that clicks Enable can enable a model. | The guarded Enable click for every model. |

Recommendation: build A and B together if Q4 gives a sign (the flag is the documented default, the sign catches a project where the console changed). Design C needs your decision before any build, because it changes the dry-run promise. The choices for C are: (C1) a dry run never clicks Enable and ends every job on the model page, so a dry run no longer tests the questionnaire; or (C2) a dry run clicks Enable only for models the owner marked as "form known" and stops before Enable for every other model.

## Design for the full run

### Detection after the click

`A.handleModelPage` replaces the single `waitForPageOtherThan(PAGE.MODEL)` with one wait for the first of these results:

1. The route leaves the model page: the current flow continues to the questionnaire. No change.
2. `S.model.isAlreadyEnabled()` holds for `K.enabledConfirmMs()` (the same two-poll rule as the skip) after the click: the job ends `done` with "enabled: Enable clicked and the enabled state observed on the model page (no questionnaire)".
3. A success snackbar or dialog that names the job's model (Phase 0, Q1): the job ends `done`. The model page state can lag, so this signal counts alone, as the success dialog does after Agree.
4. A refusal dialog (Q5): the job ends `failed` with the console's words, prefixed with the existing refusal prefix so the worker records the pair as refused (`REFUSED_PREFIX`, `extension/background/service-worker.js:556`).
5. A blocker (consent control or permission error): `failed`, as today.
6. Timeout (`enable_confirm_ms`, a new advanced setting, default from Q2, for example 90 s): `unverified`, "Enable clicked but neither the questionnaire nor the enabled state appeared; check manually". Not `failed`, because the click may have enabled the model.

Result 2 needs care. The enabled state must have been absent before the click. The handler already waits for the Enable button and only clicks when `isAlreadyEnabled()` is false, so a skip cannot turn into a false `done`.

### The Enable guard

A new function `A.clickEnableGuarded(ctx, opts)` in `extension/content/actions.js`. It is the only place that clicks the model page's Enable when the click can commit. It mirrors `clickAgreeGuarded` and checks, in order:

- the run is in progress, not stopping, and is this job's run;
- for a commit click: `run.live === true` and `settings.live_mode === true` now;
- the job is the current job, in phase `model`, and `enableClicked` is not on record;
- the URL is the job's model page (`S.urlModelSlug()`) and the job's project (`S.urlProject()`);
- no console dialog is open and no blocker shows;
- step-by-step on: a trusted Continue for the new step `K.CONFIRM_STEP.ENABLE` within `CONTINUE_MAX_AGE_MS`;
- the button is visible, enabled, reads exactly "Enable" and is the same node at the second check.

It records `enableClicked: true` on the job (add the field to `MGC.JOB_UPDATE_FIELDS`, `extension/common/constants.js:156`) before the click and checks everything again after the record, as the Agree guard does.

Which clicks go through the guard: with design A or B, the clicks on flagged or signed models. With design C, every Enable click. A plain model's Enable click that is known to open the questionnaire keeps the current `D.click` path. It is a harmless click, and the dry run needs it.

### Re-entry and the run loop

- A job with `enableClicked: true` that comes back to the model page handler (a retry after an error) never clicks again. It judges the page: enabled state means `done`, an Enable button means `unverified`.
- `content/main.js:261` (`onRecord`) adds `enableClicked`, but only for jobs where the click committed. Field name proposal: `enableCommitted` (set by the guard), so that a normal Enable click that led to the questionnaire is not counted as a purchase.
- The worker's cross-run guard (`service-worker.js:235-245`) already counts `done`. Add `enableCommitted` to `purchaseOnRecord` (`service-worker.js:330`) so an `unverified` no-form job is left out of later runs, as an `unverified` Agree job is.

### Step-by-step

A new confirmation step before the Enable click on a committing model: "FULL RUN: Continue clicks Enable, which enables `<model>` for `<project>` without a questionnaire; the project can be billed for its use." The user's own click on Enable is watched with a capture-phase listener on the node, as `S.agreements.onAgreeActivation` does, and then judged by the same wait.

### Watchdog and timing

- New phase `PHASE.MODEL_ENABLE` (or a sub-step of `model`) with its own budget in `MGC.phaseBudgetsMs` (`constants.js:267`). The watchdog check (`constants.js:281-300`) must still hold with the new budget.
- New advanced setting `enable_confirm_ms` in the options page, the export file and `TIMING_KEYS`.

### Popup, badge and texts

- Popup model list: the label "no form" next to a flagged model (`popup.js:169-179`, the same place as "manual step").
- Badge plan line (`main.js:188`): "click Enable, then the questionnaire" becomes "click Enable (guarded: enables the model, no questionnaire)" for a flagged model.
- Start confirmation in the popup: a full run with flagged models lists them, as the "manual step" models are listed today (`popup.js:626`).
- Results table: `done` gets the second meaning "Enable clicked and the enabled state seen".

## Files that change

| File | Change |
|---|---|
| `extension/content/selectors.js` | `S.model.commitSign()` (Q4), `S.model.successSignal()` (Q1), `S.model.onEnableActivation()`, reuse of `S.agreements.failureDialogs` on the model page if Q5 says so |
| `extension/content/actions.js` | `handleModelPage` post-click wait, `clickEnableGuarded`, dry-run stop, re-entry rule |
| `extension/content/main.js` | `onRecord` with `enableCommitted`, badge plan text |
| `extension/common/constants.js` | `JOB_UPDATE_FIELDS`, `CONFIRM_STEP.ENABLE`, phase and budget, `enable_confirm_ms`, models.json validation of `enablesWithoutForm` |
| `extension/background/service-worker.js` | `purchaseOnRecord`, phase handling for the new phase |
| `extension/models.json`, `scripts/models/fetch_models.py` | the flag; the fetch script keeps a hand-set flag across refreshes |
| `extension/popup/popup.js`, `options/*` | label, start confirmation, new timing field |
| `extension/test/run.sh` | the static check gets a second guard: `clickEnableGuarded` is the only caller of the commit click path, and its md5 is printed against a baseline in `docs/MAINTENANCE.md` |
| `python/mgclick/flow.py` | the reference flow learns the same result (optional, for recon) |
| `docs/dom-map.md`, `docs/MAINTENANCE.md`, `README.md`, `extension/README.md`, `store/LISTING.md`, `PRIVACY.md` check, `CHANGELOG.md`, `docs/BACKLOG.md` | the new path, the guard, the dry-run promise, the status table |

## Test plan (all of it runs in the cloud environment)

The cloud environment has Node 22, jsdom and Chromium with Playwright. It has no Google Cloud sign-in. So every test runs against fixture pages. The real console is checked once by the owner (Phase 4).

### Layer 1: offline unit tests (`extension/test/*.cjs`, jsdom)

Fixtures: a hand-made model page from the minimal HTML in `docs/dom-map.md` (no recon dump is needed, so these tests never skip). Once Phase 0 delivers dumps, a second fixture is cut from the real HTML and committed as a trimmed file (no project IDs, no account names).

New file `extension/test/enable-no-form.cjs`, cases:

1. Plain model, dry run: Enable clicked once, route change, flow continues (regression).
2. Flagged model, dry run: Enable never clicked, job `dry-run` with the new message.
3. Signed model (design B) not flagged, dry run: Enable never clicked.
4. Flagged model, full run: one guarded click; the test script swaps the Enable wrapper for the Studio wrapper 2 s later; job `done`.
5. The enabled state flickers (shows for one poll, then goes): no `done` until it holds for `enabledConfirmMs()`.
6. Success snackbar before the page state: `done` at once.
7. Refusal dialog after the click: `failed` with the refusal prefix.
8. No signal until the timeout: `unverified`, never `failed`.
9. Re-entry with `enableCommitted: true`: no second click; enabled page gives `done`, Enable button gives `unverified`.
10. Guard refusals, one case each: dry-run run, `live_mode` switched off after start, other project in the URL, other model in the URL, dialog open, blocker present, button disabled, node replaced between the checks, Stop during the record round trip (record undone).
11. Step-by-step: no click without a trusted Continue; an untrusted synthetic click is ignored; the user's own Enable click is judged and the extension does not click.

### Layer 2: worker harness (`extension/test/worker-harness.mjs`)

- `enableCommitted` on an `unverified` job leaves the pair out of the next run.
- The new phase budget arms the watchdog; the options validation refuses a watchdog smaller than the new budget.
- Export and import keep `enable_confirm_ms`.

### Layer 3: UI pages (`extension/test/ui-pages.cjs`)

- The "no form" label, the full-run start confirmation that lists flagged models, the new timing field.

### Layer 4: mocked end-to-end in Chromium (new, `extension/test/e2e-mock.mjs`)

Checked feasible in this environment on 2026-11-30: Playwright's Chromium loads the unpacked extension (`launchPersistentContext` with `--load-extension`, headless), its service worker starts, and `context.route('https://console.cloud.google.com/**')` serves fixture pages at the real console address, so the manifest's host match and the content scripts apply unchanged.

The harness serves three fixture routes (model page, questionnaire, Agreements page) and a small script in each fixture that changes the DOM after a click: Enable opens the questionnaire for a plain model, or swaps to the Studio wrapper for a flagged model. It drives the real popup page (`chrome-extension://<id>/popup/popup.html?tab=1`), presses Start, and reads `chrome.storage.local` through the service worker. Runs: a dry run and a full run over two projects and three models (plain, flagged, already enabled), with step-by-step on and off. The harness asserts every job status, the click counts per fixture (counted by the fixture script) and that no error line is in the run log.

This layer catches what jsdom cannot: real timers, real route changes in a single-page fixture, the worker's tab handling and the watchdog alarm.

### Layer 5: review

- Run `sh extension/test/run.sh` with zero skips for the new files.
- A code review of the diff at a high effort level, with one pass on the guard alone: every path from the model handler to a commit click goes through `clickEnableGuarded`, and a dry run cannot reach it.
- The md5 baselines of both guards are updated in `docs/MAINTENANCE.md` in the same commit that edits them.

### Phase 4: owner check on the real console (your machine)

1. `python/scripts/ext_dryrun.py` on a project list that includes a flagged model: every job `dry-run` or `skipped`, and the flagged model is still not enabled afterwards (look at the model page).
2. One full run, step-by-step on, on the throwaway project: one plain model and one flagged model. Expect `done` for both.
3. The same full run again: both pairs are left out (cross-run guard).

## Phases

| Phase | Where | Output |
|---|---|---|
| 0 | Your machine, signed in | Dumps and answers to Q1 to Q7; the `dom-map.md` section |
| 1 | Cloud | Owner decision on A, B or C; selectors and fixtures from the dumps |
| 2 | Cloud | Guard, handler, worker, constants, popup; layers 1 to 3 green |
| 3 | Cloud | Mocked end-to-end harness (layer 4); review (layer 5); docs and changelog; version 0.10.0 |
| 4 | Your machine | Dry run and full run on the real console |

## Risks

- A wrong success detector reports `done` for a model that is not enabled. Mitigation: the two-poll hold, a fixture from real HTML, and the Phase 4 check.
- A dry run that enables a model, if design C applies and the owner picks C2 with a wrong "form known" list. Mitigation: the owner's decision is explicit and the start confirmation lists every model whose Enable click can commit.
- The console changes the flow per region or per account. Mitigation: the timeout ends `unverified`, never `failed`, and the pair is left out of later runs.
