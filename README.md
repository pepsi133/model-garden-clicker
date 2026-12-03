<p align="center"><img src="store/icon-128.png" alt="Model Garden Clicker icon" width="128" height="128"></p>

# Model Garden Clicker

Model Garden Clicker is a Chrome extension that enables Anthropic Claude models in the Google Cloud console Model Garden for many projects. Enabling a model means filling the enablement questionnaire and accepting the Marketplace agreement, once per project and per model. Google Cloud offers no API for this flow as of October 2026, so the extension drives the console pages in your own signed-in browser: you save the questionnaire values once, paste the project IDs, tick the models and press Start.

## Get the extension

- **Chrome Web Store (one click):** https://chromewebstore.google.com/detail/fmfhgpbcpacoddjpfemghhpinhodcglp. Click **Add to Chrome**. Chrome's own guide: [Install and manage extensions](https://support.google.com/chrome_webstore/answer/2664769). The listing is being published; until the page is live, use the release package below.
- **Release package (no store):** download `model-garden-clicker-<version>.zip` from the [latest release](https://github.com/pepsi133/model-garden-clicker/releases/latest), unzip it, open `chrome://extensions`, turn on **Developer mode** and click **Load unpacked** on the unzipped folder. Chrome's own guide: [Load an unpacked extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked). Details: [Install](#install).

## See it work

One dry run, from the first click to the results table.

### 1. Save the values once

Open the options page (the **Options** button in the popup, or right-click the extension icon). Fill the questionnaire fields and click **Save**. The values are typed into every questionnaire from now on. They live in this browser's local extension storage (`chrome.storage.local`) and nowhere else.

![Options page: the questionnaire fields, the DRY RUN box ticked, Save](store/screenshots/02-options.png)

### 2. Pick projects and models, press Start

Click the extension icon. The header shows the mode, **MODE: DRY RUN** by default, and the step-by-step setting next to it (**slow mode** with a snail icon when it is on, **fast mode** with a warning-sign icon when it is off; both are switches: slide the first to FULL RUN (it asks for a confirmation), the second to fast mode). Paste project IDs, one per line. Tick the models. The list is sorted by release date, newest first. The **latest** link ticks the newest GA model of each line. **all** and **none** tick or untick every model. Press **Start**. While a run is active, **Pause** next to Stop holds the run once the current job ends; it then reads **Resume**.

![Popup: project IDs, the model checklist, Start, the results table](store/screenshots/01-popup-dry-run.png)

One console tab opens and the jobs run in order, one project and model pair at a time. A dark badge in the bottom-right corner of that tab shows what is going on, updated every second: the job and its elapsed time, then the share of jobs finished, the run's elapsed time and an estimate of the time left (the mean duration of the jobs finished so far times the jobs left, so a guess; `estimating…` until the first job has finished). The popup shows the same progress under its status line, with a thin bar.

```text
MG Clicker [DRY RUN] job 2/4 · my-project · claude-haiku-4-5 · 00:37 · 25 % · 03:47 · ~09:30 left
step: waiting for Enable button · 12 s / 60 s
then: stop before Enable (dry run) · next job: my-project · claude-sonnet-4-6
```

Leave that tab alone while a run is active. The extension refuses to act on a page that is not the job's project, and a job whose page changed under it ends `failed`.

### 3. Step-by-step: the panel waits for you

With **Step-by-step confirmation** on, the extension fills a page and then stops. The badge becomes a panel with **Continue**, **Skip** and **Stop**: before Next on the questionnaire, and before Agree in a full run. Press Continue and the extension clicks the button; Skip ends the job without clicking and the run moves on; click the console's own button instead and the extension notices and carries on. The watchdog is paused while the panel waits, so taking your time never fails the job.

![Step-by-step panel on the filled questionnaire: Continue clicks Next, Stop ends the run](store/screenshots/03-step-by-step-panel.png)

### 4. A dry run stops before Enable

Since 1.1.0 a dry run opens each model page and stops before the Enable button. In some projects the Enable click alone enables the model, with no questionnaire and no Agreements page, so a dry run never clicks it. The job ends `dry-run`, or `skipped` when the model page already shows the model as enabled. A dry run no longer fills the questionnaire.

In a full run the job clicks Enable through its own guard. Then one of two things happens:

- The questionnaire opens. The job fills it, clicks Next, checks that the Agreements page is its own (project, product and exact model version), ticks the terms checkbox and clicks Agree.
- The model page shows the model as enabled ("Open in studio", or the console's "The model is enabled successfully."). The job ends `done`.

The screenshot shows the Agreements page with the terms checkbox ticked and Agree untouched, the stop point of a dry run before 1.1.0.

![The Agreements page: the terms checkbox ticked, Agree untouched, the panel's Stop](store/screenshots/04-dry-run-agreements.png)

### 5. Read the results

The popup lists one row per job. **Open in a tab** shows the same page in a normal tab, where the table and the log grow with the window.

![The popup opened in a tab: one row per job, dry-run and skipped](store/screenshots/05-popup-in-tab.png)

| Status | Meaning |
|---|---|
| `dry-run` | Dry run: stopped on the model page before Enable; nothing clicked. |
| `done` | Full run: Agree clicked and the console's "Successfully purchased" dialog seen. Or: Enable clicked and the model page then showed the model as enabled, with no questionnaire. |
| `unverified` | Full run: Agree or Enable clicked (or the console reported a purchase), no confirmation seen. Check that project by hand. Later runs leave the pair out. |
| `skipped` | The model was already enabled in that project, or an earlier run recorded the pair as done or skipped. |
| `skipped-by-you` | Step-by-step: you pressed **Skip** on the panel before Next or Agree. Nothing further was clicked, nothing was purchased, and a later run attempts the pair again. |
| `not-enabled` | Check only: the model page offers the Enable button, or the "Enable APIs" dialog shows. Nothing was clicked, and a later run attempts the pair again. |
| `failed` | The reason is in the message: a rejected field, a page that was not the job's, a timeout, a console error dialog. |
| `stopped` | You pressed Stop, or the extension was reloaded during the run. |

The log under the table keeps the last 50 lines, with the milliseconds since the job started on every step. Every run's full log is kept on the **Runs** page (the link in the popup's header): every line, with the run's start, end, mode, jobs and results, downloadable as a text file, for the last 50 runs by default (the "Runs to keep" setting in the options page). See [`extension/README.md`](extension/README.md), "The Runs page".

### Deep links

A link can open the popup in a tab with the project IDs and the models filled in, so a ticket or a runbook can hand over the exact values. The link is the popup page's own URL with three keys (`v`, `projects`, `models`), for the address bar and bookmarks:

```text
chrome-extension://fmfhgpbcpacoddjpfemghhpinhodcglp/popup/popup.html?tab=1&v=1&projects=p-a,p-b&models=latest
```

`fmfhgpbcpacoddjpfemghhpinhodcglp` is the Chrome Web Store install's id; an unpacked copy has another id (shown on `chrome://extensions`). The popup tab first asks, in a dialog built from the validated values only: the number and the list of project IDs, the models (`latest` resolved to the concrete slugs on this machine, or "no models ticked"), and that nothing starts until you press **Start**. OK fills the form and shows a "Filled from a link" banner with a **Clear** button; Cancel changes nothing. A link never starts a run and never changes the mode, step-by-step, the include-done box, the questionnaire or the timing. A link with any other key, an invalid id or slug, more than 200 projects, more than 13 models or more than 16,384 characters is refused as a whole, and a link that opens while a run is active is dropped with one error line. Details and limits: [`extension/README.md`](extension/README.md), "Open the popup from a link". The threat model summary: [`docs/scoping/README.md`](docs/scoping/README.md). [`scripts/deep-link/`](scripts/deep-link/) holds two small generators (`mgc_link.py`, `mgc-link.sh`) that print such a link for a project list and a model list.

![The popup filled from a link: the "Filled from a link" banner with Clear, two project IDs, the latest models ticked, Start not pressed](docs/images/popup-filled-from-link.png)

## What a job does

```mermaid
sequenceDiagram
    participant You
    participant Popup
    participant Worker as Service worker
    participant Tab as Console tab
    You->>Popup: paste project IDs, tick models, Start
    Popup->>Worker: start, with the mode the banner shows
    loop one job per project and model pair
        Worker->>Tab: open the model page
        alt DRY RUN
            Tab-->>Worker: dry-run (Enable not clicked)
        else FULL RUN
            Tab->>Tab: click Enable once, guarded
            alt the model page shows the model as enabled
                Tab-->>Worker: done (no questionnaire)
            else the questionnaire opens
                Tab->>Tab: fill the questionnaire, click Next, tick the terms checkbox
                Tab->>Tab: click Agree once, guarded
                Tab-->>Worker: done, unverified or failed
            end
        end
    end
    Worker-->>Popup: results table and log
```

If the console opens its "Enable APIs" dialog (the Agent Platform API is not enabled in the project yet), the extension clicks that dialog's Enable button, waits for it to close and continues, unless the project's API-enablement policy in the options page says ask (a panel asks you) or never (the job fails and names the API). Some model pages need a manual consent step before Enable works: any extra checkbox on the model, questionnaire or Agreements page (the terms box, the questionnaire's own form and its dropdown panel excepted), an accept button in a console banner, or a dialog checkbox labelled with consent wording. Such a job ends `failed` at once with a message that quotes it, and nothing in it is clicked. A permission error shown by the console ends the job `failed` with `missing permission:` and the console's words. While either shows, nothing is clicked, not even the "Enable APIs" dialog's Enable. Once Agree was clicked (or the console reported a purchase), a job never ends `failed` unless the console itself refused the purchase: it ends `unverified`, and later runs leave that pair out. The same holds after an Enable click whose outcome is not clear: the job ends `unverified`.

## Modes

**DRY RUN** is the default and the box is ticked in the options page. The job stops on the model page before Enable. Neither Enable nor Agree is clicked, and no model is approved, purchased or enabled. If the "Enable APIs" dialog shows, its own Enable is still clicked: it enables the Agent Platform API in the project, not a model. Use it to check the project IDs, the access and which models are already enabled. (Before 1.1.0 a dry run clicked Enable and stopped on the Agreements page. In some projects that click enables the model, so 1.1.0 stopped doing it.)

**FULL RUN** is the box unticked (or the popup banner switched, which asks for a confirmation). Starting a run asks once more. The extension then clicks Enable once per job, through its own guard. In some projects that click enables the model at once, and the job ends there. Otherwise the extension clicks Agree once per job. Agree accepts the publisher's terms and makes a Marketplace purchase that bills the project. The click only happens when every line below holds:

```text
click Agree only when
  the run was started as FULL RUN and the setting did not change since
  the page is /marketplace/agreements/anthropic/... with the job's ?project=
  the product id equals the one recorded from the questionnaire URL
  the Purchase summary names the job's model, exact version
  the terms checkbox is verified ticked
  no console dialog is open
  step-by-step on: you pressed Continue for this step within 5 minutes
  -> one click per job, never a second one
```

**Check only** is a per-run box in the popup, for a dry run only. The extension opens each model page, reads whether the model is enabled and clicks nothing, not even the "Enable APIs" dialog's Enable. Each job ends `skipped` (already enabled), `not-enabled` or `failed`, and the Runs page download is the inventory. FULL RUN refuses the box. A `skipped` pair is still left out of later runs.

**Step-by-step confirmation** works in either mode (see step 3 above). The two settings can be switched in the options page or from the popup's header, never while a run is active.

The options page's **Advanced** section can export every setting to one JSON file and import it again. The DRY RUN mode is never in that file.

Every detail of the popup, the options page, the step-by-step panel and the advanced timing settings is in [`extension/README.md`](extension/README.md).

## Install

**From the release ZIP.** Download `model-garden-clicker-<version>.zip` from the [GitHub releases](https://github.com/pepsi133/model-garden-clicker/releases) and unzip it. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the unzipped folder. Pin the icon from the extensions menu.

**From a clone.** The same steps, picking the `extension/` folder of the repository. There is no build step. After editing a file, click the reload icon on the extension's card.

**From the Chrome Web Store.** The store page, https://chromewebstore.google.com/detail/fmfhgpbcpacoddjpfemghhpinhodcglp, installs it with one click once the listing is published.

Sign in to the Google Cloud console in the same Chrome profile with an account that can enable models in the projects you list.

## Safety

- Dry-run mode is the default. In dry-run mode the extension never clicks the model page's Enable or Agree. The "Enable APIs" dialog still follows the API-enablement policy below.
- A full run (the DRY RUN box unticked, or the popup banner switched to MODE: FULL RUN) clicks Enable and Agree and makes Marketplace purchases that bill the project. In some projects the Enable click enables the model at once. A full run asks for a confirmation when you press Start.
- Enable and Agree are each clicked through one guarded function and at most once per job; the offline tests check that no other code path reaches either button.
- The "Enable APIs" dialog's Enable changes a project's service configuration. The options page sets a policy for it, per project if needed: enable (the default), ask (a panel in the console tab asks you each time) or never (for projects whose APIs Terraform or another tool manages: nothing is clicked and the job fails naming the API). Every decision is logged with the project and the API.
- The extension stores values only in local browser storage. It does not sync values to an account and sends nothing to the developer or to anyone else.
- The extension asks for host access to the console origin only (`https://console.cloud.google.com/*`) plus `storage` and `alarms`; the install prompt mentions no browsing history.
- Read [`PRIVACY.md`](PRIVACY.md) for the privacy policy.

## Repository map

```text
model-garden-clicker/
├── extension/            # the Chrome extension (Manifest V3, no build step); README.md is the user manual
│   ├── background/       # service worker: queue, worker tab, run id, watchdog
│   ├── content/          # page handlers; selectors.js holds every console locator
│   ├── popup/ options/ runs/  # the three pages; common/ holds constants, option lists, the per-run log module (runlog.js) and the theme
│   └── test/             # offline tests that run against recorded console pages
├── python/               # Selenium harness: records the console pages and runs the extension end to end
├── docs/                 # dom-map.md (the console DOM), MAINTENANCE.md, models.md, BACKLOG.md, scoping/README.md (index of the scoping documents) and 02-gitlab-runner-service-account.md, images/ (README images)
├── store/                # Chrome Web Store listing text, icon, screenshots, checklist
├── scripts/              # build-extension-zip.sh (the store package), icon-palette.py (the theme)
└── PRIVACY.md            # privacy policy
```

## When the console changes

The console DOM was recorded on 2026-10-07. Selectors can break when Google changes the console pages; a locator that no longer matches makes the job fail cleanly instead of guessing. [`docs/MAINTENANCE.md`](docs/MAINTENANCE.md) is the repair guide: record the new pages with the harness, compare them with `docs/dom-map.md`, update `extension/content/selectors.js`, run the offline suite against the new dumps, run one browser dry run, bump the version and tag.

## Changelog

Every version's changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

## License

This repository uses the Apache License, Version 2.0. Read `LICENSE` for the full text. Model Garden Clicker is an independent tool and is not affiliated with, endorsed by or supported by Google or Anthropic.
