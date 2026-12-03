# Chrome Web Store update: 1.1.0

The owner's checklist for the developer dashboard. The store refuses a
version that it has already seen. 1.1.0 is new and higher than 1.0.0.
Work through the list in order. If the store never received 1.0.0, this
list also covers every 1.0.0 change.

## Package

- [ ] Upload `dist/model-garden-clicker-1.1.0.zip`, built by
      `sh scripts/build-extension-zip.sh` (or the zip attached to the GitHub
      release `v1.1.0`).
- [ ] The dashboard shows version 1.1.0 and the same three permissions
      (`storage`, `alarms`, host `https://console.cloud.google.com/*`).

## Store listing tab

- [ ] Paste the Description from `store/LISTING.md` (3,967 characters,
      under the 4,000 limit). Paragraphs that changed in 1.1.0: steps 1 to
      5, DRY RUN, FULL RUN and the step-by-step paragraph. Title, Summary
      and the other fields are unchanged.
- [ ] Paste the release notes from `store/RELEASE-NOTES-TO-PASTE.md` (the
      `v1.1.0` block).
- [ ] Re-shoot `store/screenshots/04-dry-run-agreements.png`. It shows the
      Agreements page, the stop point of a dry run before 1.1.0. A 1.1.0
      dry run stops on the model page before Enable. Either capture a full
      run with step-by-step on, waiting before Agree, or capture the dry
      run's result on the model page.
- [ ] Re-shoot `store/screenshots/03-step-by-step-panel.png`: the panel
      has Continue / Skip / Stop, and it now also waits before Enable.
- [ ] If the store never received 1.0.0, also re-shoot
      `01-popup-dry-run.png` (the "Check only" box, the slider switches,
      the progress line), `02-options.png` (the "API enablement" section)
      and `05-popup-in-tab.png` (the slider switches, the progress line).
- [ ] README images under `docs/images/` stay unchanged.
- [ ] Upload the screenshots in numeric order, 1280x800 PNG, no alpha.

## Privacy tab

- [ ] Permissions unchanged (`storage`, `alarms`, the console host): no new
      permission justification.
- [ ] `PRIVACY.md` unchanged: the extension still sends nothing anywhere.
- [ ] The single purpose text is unchanged.

## After the paste

- [ ] Save the draft, submit for review.
- [ ] Delete the "Re-paste needed" note at the top of `store/LISTING.md`.

## How to capture the screenshots

`store/README.md` (section Screenshots) describes the method: the two
popup captures (01 and 05) come from the headless layout probe's fake
storage, `python/scripts/popup_layout.py`, which shows no real value. The
console captures (03 and 04) and the options capture (02) are taken from
the real pages, with project IDs, the account avatar, every questionnaire
value and the billing lines covered with the local background colour (see
`store/README.md`). `store/CHECKLIST.md` lists the dashboard tabs.
