/*
 * Layer 4 of docs/scoping/05-enable-without-form.md: a mocked end-to-end
 * run in Chromium. Playwright loads the unpacked extension. A local HTTPS
 * server (a throwaway self-signed certificate made with openssl) serves
 * the fixture pages, and Chromium maps console.cloud.google.com to it
 * (--host-resolver-rules, --ignore-certificate-errors, --no-proxy-server),
 * so the content scripts, the worker, its tab handling, real timers and
 * the watchdog all run unchanged at the real console address, and no
 * request reaches the real console. (context.route() is not used: it does
 * not see the first load of a tab the extension creates, which then went
 * to the network.) The real popup page (popup.html?tab=1) is
 * driven: projects typed, the model ticked, Start pressed, the full-run
 * confirm accepted. chrome.storage.local is read through the service worker.
 *
 * The model page fixture behaves by project:
 *   e2e-noform*   the Enable click enables the model (Phase 0 run 1): the
 *                 "Enabling model" snackbar, then the Studio wrapper and
 *                 "The model is enabled successfully.";
 *   e2e-enabled   the model is already enabled (the Studio wrapper);
 *   e2e-plain     the Enable click opens the questionnaire route (a stub
 *                 page: the questionnaire fill and the Agreements page are
 *                 proven by the jsdom suites, not here).
 * Every Enable click on a fixture is counted here (the page reports it to
 * a routed URL).
 *
 * This proves wiring only. It does not prove the real console's DOM or
 * timing: the owner's verification after the release does that.
 *
 * Needs Playwright with its Chromium and openssl (the cloud session has
 * them). When one is missing, the file reports one skip (run.sh
 * accepts it only with MGC_ALLOW_SKIP=1; the release workflow's strict
 * pass does not run this file).
 */
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import https from "https";
import fs from "fs";
import os from "os";
import { execFileSync } from "child_process";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, "..");
const SLUG = "claude-haiku-4-5";

let passed = 0, failed = 0, skipped = 0, finished = false;
process.on("exit", () => { if (!finished) { console.log("FAIL the test file ended without its summary"); process.exitCode = 1; } });
function ok(cond, label, detail) {
  if (cond) { passed += 1; console.log("ok   " + label); }
  else { failed += 1; console.log("FAIL " + label + (detail !== undefined ? " -> " + String(detail).slice(0, 400) : "")); }
}
function finish() {
  finished = true;
  const tail = `(${passed} passed, ${failed} failed, ${skipped} skipped)`;
  if (failed) { console.log(`FAILED e2e mock: ${passed} passed, ${failed} failed, ${skipped} skipped`); process.exit(1); }
  console.log(`ALL E2E MOCK CHECKS PASSED ${tail}`);
}

let chromium;
try { ({ chromium } = require("playwright")); } catch (e) { chromium = null; }

const MODEL_PREFIX = "/agent-platform/publishers/anthropic/model-garden/";
const QUESTIONNAIRE = "/agent-platform/model-garden/questionnaire";

function modelPage(project) {
  const enabled = project === "e2e-enabled";
  const cta = enabled
    ? '<vai-model-garden-call-to-action-button-stack><div><vertex-ai-open-generation-ai-studio-button><a href="#"> Open in studio </a></vertex-ai-open-generation-ai-studio-button></div></vai-model-garden-call-to-action-button-stack>'
    : '<vertex-ai-request-access-button id="wrap"><button id="enable"> Enable </button></vertex-ai-request-access-button>';
  const behavior = project.startsWith("e2e-noform") ? "noform" : project === "e2e-plain" ? "plain" : "none";
  return `<!doctype html><html><head><title>Model Garden</title></head><body><div role="main"><h1>Claude Haiku 4.5</h1>${cta}</div>
<script>
(function () {
  const btn = document.getElementById("enable");
  if (!btn) return;
  const behavior = ${JSON.stringify(behavior)};
  const project = ${JSON.stringify(project)};
  const snack = (text) => { const s = document.createElement("mat-snack-bar-container"); s.innerHTML = "<simple-snack-bar>" + text + "</simple-snack-bar>"; document.body.appendChild(s); return s; };
  btn.addEventListener("click", function () {
    fetch("/__mgc/click?what=enable&project=" + encodeURIComponent(project) + "&trusted=" + (event && event.isTrusted ? 1 : 0));
    if (behavior === "noform") {
      setTimeout(function () {
        const p = snack("Enabling model, it may take a few seconds.");
        setTimeout(function () {
          p.remove();
          document.getElementById("wrap").remove();
          document.querySelector('[role="main"]').insertAdjacentHTML("beforeend", '<vai-model-garden-call-to-action-button-stack><div><vertex-ai-open-generation-ai-studio-button><a href="#"> Open in studio </a></vertex-ai-open-generation-ai-studio-button></div></vai-model-garden-call-to-action-button-stack>');
          snack("The model is enabled successfully.");
        }, 800);
      }, 300);
    } else if (behavior === "plain") {
      setTimeout(function () {
        history.pushState(null, "", ${JSON.stringify(QUESTIONNAIRE)} + "?project=" + project + "&model=publishers/anthropic/models/${SLUG}&mp=anthropic/anthropic-123.cloudpartnerservices.goog");
        document.querySelector('[role="main"]').innerHTML = "<p>questionnaire stub</p>";
      }, 300);
    }
  });
})();
</script></body></html>`;
}

async function main() {
  if (!chromium) { skipped += 1; console.log("skip e2e mock (playwright is not installed)"); finish(); return; }
  const clicks = [];
  let server;
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mgc-e2e-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=console.cloud.google.com"], { stdio: "ignore" });
    server = https.createServer({ key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) }, (req, res) => {
      const url = new URL(req.url, "https://console.cloud.google.com");
      const send = (status, body) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
      if (url.pathname === "/__mgc/click") {
        clicks.push({ what: url.searchParams.get("what"), project: url.searchParams.get("project"), trusted: url.searchParams.get("trusted") === "1" });
        return send(204, "");
      }
      if (url.pathname.startsWith(MODEL_PREFIX)) return send(200, modelPage(url.searchParams.get("project") || ""));
      if (url.pathname === "/favicon.ico") return send(404, "");
      return send(200, "<!doctype html><html><body><p>stub</p></body></html>");
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  } catch (e) {
    skipped += 1; console.log(`skip e2e mock (the local HTTPS server could not start: ${String(e.message).split("\n")[0]})`); finish(); return;
  }
  const port = server.address().port;
  let context;
  try {
    context = await chromium.launchPersistentContext("", {
      headless: true, channel: "chromium",
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, `--host-resolver-rules=MAP console.cloud.google.com 127.0.0.1:${port}`, "--ignore-certificate-errors", "--no-proxy-server"]
    });
  } catch (e) {
    server.close();
    skipped += 1; console.log(`skip e2e mock (Chromium could not start: ${String(e.message).split("\n")[0]})`); finish(); return;
  }
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
    const extId = new URL(sw.url()).host;
    const version = await sw.evaluate(() => chrome.runtime.getManifest().version);
    ok(/^\d+\.\d+\.\d+$/.test(version), `the unpacked extension loaded (version ${version})`);
    const storage = (keys) => sw.evaluate((k) => chrome.storage.local.get(k), keys);
    const setStorage = (o) => sw.evaluate((v) => chrome.storage.local.set(v), o);
    const errors = (log) => (log || []).filter((l) => l.level === "error").map((l) => l.msg);

    // Questionnaire values (the Start check needs them) and short timings within their bounds.
    const settings = { business_name: "E2E Ltd", business_website: "https://e2e.example", contact_email: "ops@e2e.example", headquarters: "Poland", industry: "Technology", intended_users: "Internal employees", use_cases: "Testing", aup_additional_requirements: "no", aup_details: "", live_mode: false, step_by_step: false };
    const timing = { model_ready_ms: 5000, nav_ms: 3000, form_ready_ms: 1000, form_valid_ms: 500, next_button_ms: 500, agreements_ready_ms: 2000, confirm_ms: 2000, agree_grace_ms: 1000, api_dialog_close_ms: 2000, enable_confirm_ms: 10000, poll_ms: 100, settle_ms: 0, watchdog_min: 2 };
    await setStorage({ settings, timing });

    const runWith = async (label, { projects, live, stepByStep, onTab }) => {
      await setStorage({ settings: Object.assign({}, settings, { live_mode: live, step_by_step: stepByStep === true }) });
      const popup = await context.newPage();
      const dialogs = [];
      popup.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
      await popup.goto(`chrome-extension://${extId}/popup/popup.html?tab=1`);
      await popup.waitForSelector(`#models input[type=checkbox][value="${SLUG}"]`);
      await popup.fill("#projects", projects.join("\n"));
      await popup.evaluate((slug) => { for (const cb of document.querySelectorAll("#models input[type=checkbox]")) { if (cb.checked !== (cb.value === slug)) cb.click(); } }, SLUG);
      const before = clicks.length;
      const startedAfter = Date.now();
      const tabsBefore = new Set(context.pages());
      await popup.click("#start");
      await popup.waitForTimeout(300);
      const started = await storage(["running", "run"]);
      ok(started.run && started.run.startedAt >= startedAfter && started.run.live === live, `${label}: the run started from the popup (${live ? "FULL RUN" : "DRY RUN"})`, JSON.stringify(started));
      if (onTab) {
        const tab = context.pages().find((p) => !tabsBefore.has(p) && p !== popup) || null;
        await onTab(tab);
      }
      const deadline = Date.now() + 90000;
      let st;
      for (;;) {
        st = await storage(["running", "queue", "log", "run", "purchased_pairs"]);
        if (st.running !== true || Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      await popup.close();
      ok(st.running === false, `${label}: the run finished (${st.run && st.run.reason})`);
      return { st, clicks: clicks.slice(before), dialogs };
    };
    const byProject = (q) => Object.fromEntries((q || []).map((j) => [j.projectId, j]));

    console.log("--- dry run: never clicks Enable");
    {
      const { st, clicks: c } = await runWith("dry run", { projects: ["e2e-noform", "e2e-enabled"], live: false });
      const q = byProject(st.queue);
      ok(q["e2e-noform"] && q["e2e-noform"].status === "dry-run" && /stopped before Enable/.test(q["e2e-noform"].message), "no-form project: dry-run, stopped before Enable", JSON.stringify(q["e2e-noform"]));
      ok(q["e2e-enabled"] && q["e2e-enabled"].status === "skipped", "enabled project: skipped", JSON.stringify(q["e2e-enabled"]));
      ok(c.length === 0, "no Enable click at all in a dry run", JSON.stringify(c));
      ok(errors(st.log).length === 0, "no error line in the run log", errors(st.log).join(" | "));
    }

    console.log("--- full run, step-by-step off");
    {
      const { st, clicks: c, dialogs } = await runWith("full run", { projects: ["e2e-noform", "e2e-enabled", "e2e-plain"], live: true });
      ok(dialogs.length === 1 && /In some projects the Enable click enables the model at once\./.test(dialogs[0]), "the full-run confirm names the Enable risk", dialogs.join(" | "));
      const q = byProject(st.queue);
      ok(q["e2e-noform"].status === "done" && q["e2e-noform"].message === "enabled: Enable clicked and the enabled state seen on the model page (no questionnaire)" && q["e2e-noform"].enableCommitted === true, "no-form project: done, enableCommitted", JSON.stringify(q["e2e-noform"]));
      ok(q["e2e-enabled"].status === "skipped", "enabled project: skipped", JSON.stringify(q["e2e-enabled"]));
      ok(q["e2e-plain"].enableClicked === true && q["e2e-plain"].enableCommitted !== true && q["e2e-plain"].status === "failed" && /questionnaire/.test(q["e2e-plain"].message), "plain project: Enable led to the questionnaire route (the stub then fails the form wait); nothing committed", JSON.stringify(q["e2e-plain"]));
      const per = (p) => c.filter((x) => x.project === p).length;
      ok(per("e2e-noform") === 1 && per("e2e-plain") === 1 && per("e2e-enabled") === 0, "exactly one Enable click per job that needed one", JSON.stringify(c));
      ok((st.purchased_pairs || []).includes(`e2e-noform/${SLUG}`) && !(st.purchased_pairs || []).includes(`e2e-plain/${SLUG}`), "the purchased-pairs memory holds the enabled pair only", JSON.stringify(st.purchased_pairs));
      ok(st.log.some((l) => /phase model_enable/.test(l.msg)) && st.log.some((l) => /Enable click recorded/.test(l.msg)), "the worker logged the model_enable phase and the click record");
      ok(errors(st.log).length === 0, "no error line in the run log", errors(st.log).join(" | "));
    }

    console.log("--- the same full run again: the enabled pair is left out");
    {
      const { st, clicks: c } = await runWith("repeat", { projects: ["e2e-noform"], live: true });
      const q = byProject(st.queue);
      ok(q["e2e-noform"].status === "skipped" && q["e2e-noform"].leftOut === "done", "left out as done in an earlier run", JSON.stringify(q["e2e-noform"]));
      ok(c.length === 0, "no Enable click", JSON.stringify(c));
    }

    console.log("--- full run, step-by-step on: a trusted Continue clicks Enable");
    {
      const { st, clicks: c } = await runWith("step-by-step", {
        projects: ["e2e-noform-sbs"], live: true, stepByStep: true,
        onTab: async (tab) => {
          ok(!!tab, "the run opened its console tab");
          if (!tab) return;
          const cont = await tab.waitForSelector('#mgc-panel button[data-action="continue"]', { timeout: 20000 });
          const text = await tab.textContent("#mgc-panel");
          ok(/Continue clicks Enable\. In some projects this enables/.test(text), "the panel explains the Enable step", text.slice(0, 200));
          await new Promise((r) => setTimeout(r, 500));
          ok(clicks.filter((x) => x.project === "e2e-noform-sbs").length === 0, "nothing clicked while the panel waits");
          await cont.click();
        }
      });
      const q = byProject(st.queue);
      ok(q["e2e-noform-sbs"].status === "done" && q["e2e-noform-sbs"].enableCommitted === true, "done after the Continue", JSON.stringify(q["e2e-noform-sbs"]));
      ok(c.length === 1, "one Enable click", JSON.stringify(c));
      ok(errors(st.log).length === 0, "no error line in the run log", errors(st.log).join(" | "));
    }
  } finally {
    await context.close();
    server.close();
  }
  finish();
}

main().catch((e) => { failed += 1; console.log("FAIL e2e mock threw: " + (e && e.stack || e)); finish(); });
