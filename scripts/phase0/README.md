# Phase 0 capture: what the model page does after Enable

This folder holds a read-only DevTools snippet for Phase 0 of [`docs/scoping/05-enable-without-form.md`](../../docs/scoping/05-enable-without-form.md). You run it once in your own signed-in Chrome. No Selenium, no driver, no second profile and no install are needed.

## What it does and does not do

- It reads the model page once a second for 90 s: the Enable button area, dialogs, snackbars and banners.
- It never clicks, types, sends a request, or writes to cookies, storage or files. The only Enable click is yours.
- It skips the console header, the navigation and the account menu.
- It saves no page text outside those areas, and no screenshots. The element structure keeps tags and a few attributes, with every text removed.
- It hides the project ID from the URL, email addresses, billing account IDs, every run of 6 or more digits, and the extra strings that you type into its prompt.

## Is it one-time and ephemeral?

Yes, with three local traces that you can remove:

1. The snippet lives only in the tab's memory. Closing or reloading the tab deletes it and its samples. It installs nothing, so it does not run on any other page and does not start again.
2. Chrome keeps the commands that you typed into the DevTools Console in its console history, in your Chrome profile. The snippet itself is in that history, but it holds no secrets, because you type your names into the prompt and not into the Console. To remove it: right-click in the Console and choose **Clear console history**.
3. `copy(...)` puts the redacted JSON on your clipboard. If you use a clipboard manager, delete the entry there.

Chrome can also ask you to type `allow pasting` the first time you paste into DevTools. Chrome remembers that choice in your profile. It is a Chrome setting, not part of the snippet.

## Steps

1. In your own Chrome, open the model page of the model to test, in a project where it is not enabled yet. Wait until the Enable button shows.
2. Open DevTools (`Cmd+Option+J` on macOS, `Ctrl+Shift+J` elsewhere), on the Console tab.
3. Copy all of [`capture_enable.snippet.js`](capture_enable.snippet.js), unchanged. Paste it into the Console and press Enter.
4. A browser prompt asks for extra strings to hide, separated by `|`. Type your project's display name, your organization's name and your own name. Leave it empty if none of them can show on the page.
5. Click **Enable** on the page within 90 s. For the control run, do not click.
6. Wait for `MG capture: done` (or run `__mgcCapture.stop()`).
7. Run `copy(__mgcCapture.result())` and paste the clipboard into a local file outside git, for example `python/recon/phase0-a.json` (`python/recon/` is gitignored).
8. Read the file. Search it for your names, your project and `@`. Only then paste it into the cloud session.
9. Close the tab. Clear the console history if you want (see above).

Run order: first the control run on a model page without a click, to see that the fields fill. Then the run with your Enable click.

If the page reloads fully after your click, the capture ends without a result. That is itself an answer for the plan (the click reloads the page). Write that down and tell the cloud session.
