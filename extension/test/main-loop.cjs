/*
 * The content script's page loop (content/main.js) end to end, with a fake
 * `chrome` on the jsdom window: storage reads come from a state object and
 * runtime messages are answered the way the worker would. The page is a
 * minimal model page; the model handler is replaced per scenario so the
 * loop's own logic is what is exercised:
 *   - assertMayAct() refuses after Stop, after the run was replaced and when
 *     the tab's ?project= is not the job's, and the loop reports stopped /
 *     stopped / failed;
 *   - the tick-level project check reports failed before any handler runs;
 *   - a cleared "Enable APIs" dialog resets `handled` so the page handler
 *     runs again;
 *   - a handler that keeps failing is given MAX_ATTEMPTS_PER_PAGE attempts,
 *     then the job fails naming the page and the last error; a fatal error
 *     ends the job at once;
 *   - a tab that is not the worker tab never runs a handler;
 *   - an idle tab (no run) reads storage once at load and then not at all
 *     until storage.onChanged reports a run; a tab whose run ended stops
 *     polling;
 *   - advanced timing stored under KEYS.TIMING is applied to the constants,
 *     the "page detected" / "action" marks carry +ms since the job started,
 *     the badge shows job, project, model, step with its timeout, plan and
 *     the next job, and the step line is mirrored into the job record.
 * With the real ticked Agreements dump present (run A), the loop is also
 * run live on it: one Agree click and an unverified result (no dialog can
 * appear in a dump), and no click when the console stripped ?project=.
 * With step-by-step on, on the same dump: the "Enable APIs" dialog that
 * opens during the wait is cleared and a trusted Continue then clicks
 * Agree once (not a failed job); an error dialog disables Continue and a
 * Stop written to storage ends the loop with stopped; in a dry run the
 * Next job / Stop panel ends the job dry-run (Stop with stopAfter).
 */
"use strict";
const vm = require("vm");
const fs = require("fs");
const path = require("path");
const E = require("./lib/env.cjs");
const { ok, skip } = E;

const MODEL_URL = "https://console.cloud.google.com/agent-platform/publishers/anthropic/model-garden/claude-haiku-4-5?project=proj-one";
const MODEL_HTML = '<!doctype html><html><head></head><body><vai-model-garden-call-to-action-button-stack>' +
  '<vertex-ai-request-access-button><button> Enable </button></vertex-ai-request-access-button></vai-model-garden-call-to-action-button-stack></body></html>';
const API_DIALOG = '<div class="cdk-overlay-container"><mat-dialog-container role="dialog"><apis-enabler><h1 matdialogtitle> Enable APIs </h1>' +
  '<div matdialogcontent>The Agent Platform API must be enabled to use this page.</div><div matdialogactions><button> Cancel </button><button> Enable </button></div></apis-enabler></mat-dialog-container></div>';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (fn()) return true; await sleep(20); }
  return fn();
}

/**
 * Build a window at `url` with the fake chrome, replace the model handler
 * with `handler` (null keeps the real one), load badge.js + main.js and
 * return { env, state, results, logs, stop }.
 */
function boot(opts) {
  const env = E.makeEnv({ html: opts.html || MODEL_HTML, url: opts.url || MODEL_URL });
  if (opts.forms) E.rehydrate(env.document, opts.forms);
  const live = opts.live === true;
  const state = {
    settings: Object.assign({ business_name: "b", business_website: "https://b.example", contact_email: "a@b.example", headquarters: "x", industry: "x", intended_users: "x", use_cases: "x", aup_additional_requirements: "no", aup_details: "", live_mode: live, step_by_step: opts.stepByStep === true }, opts.settings),
    queue: opts.queue || [Object.assign({ projectId: "proj-one", modelSlug: "claude-haiku-4-5", modelName: "Claude Haiku 4.5", status: "running", phase: "navigate", productId: null, agreeClicked: false }, opts.job)].concat(opts.moreJobs || []),
    current: opts.current === null ? null : (opts.current || { jobIndex: 0, phase: "navigate" }),
    run: opts.run || { runId: "r1", live },
    running: true,
    stop_requested: false,
    timing: opts.timing || null,
    summary_ack: opts.summary || null
  };
  if (opts.running === false) state.running = false;
  const results = [], logs = [], logEntries = [], phases = [], updates = [], listeners = [], acks = [], sent = [];
  let gets = 0;
  let isWorkerTab = opts.workerTab !== false;
  env.win.chrome = {
    storage: {
      local: { get: async (keys) => { gets += 1; const o = {}; for (const k of keys) o[k] = JSON.parse(JSON.stringify(state[k] === undefined ? null : state[k])); return o; } },
      onChanged: { addListener: (fn) => listeners.push(fn) }
    },
    runtime: {
      lastError: undefined,
      sendMessage: (m, cb) => {
        let reply = { ok: true };
        sent.push(JSON.parse(JSON.stringify(m)));
        if (m.type === env.K.MSG.WHOAMI) reply = { isWorkerTab, showsSummary: isWorkerTab && !!state.summary_ack && state.summary_ack.ack !== true };
        else if (m.type === env.K.MSG.SUMMARY_ACK) { acks.push(m); if (state.summary_ack && state.summary_ack.runId === m.runId) state.summary_ack.ack = true; }
        else if (m.type === env.K.MSG.SET_PHASE) { phases.push(m.awaiting ? `${m.phase}(${m.awaiting})` : m.phase); state.current.phase = m.phase; state.current.awaiting = m.awaiting || null; state.queue[0].phase = m.phase; }
        else if (m.type === env.K.MSG.JOB_UPDATE) { updates.push(m.fields); Object.assign(state.queue[0], m.fields); }
        else if (m.type === env.K.MSG.JOB_RESULT) { results.push(m); state.current.phase = "finished"; if (m.stopAfter === true) state.stop_requested = true; }
        else if (m.type === env.K.MSG.STOP) { state.stop_requested = true; state.running = false; }
        else if (m.type === env.K.MSG.LOG) { logs.push(m.msg); logEntries.push({ level: m.level, msg: m.msg }); }
        setTimeout(() => cb(reply), 1);
      }
    }
  };
  env.K.URL_POLL_MS = 20;
  env.K.TIMEOUTS.CONFIRM = 300; env.K.TIMEOUTS.AGREEMENTS_READY = 300; env.K.TIMEOUTS.MODEL_READY = opts.modelReady || 300; env.K.TIMEOUTS.NAV = 300; env.K.TIMEOUTS.ENABLE_CONFIRM = 300;
  if (opts.handler) env.A.handleModelPage = opts.handler;
  if (opts.agreementsHandler) env.A.handleAgreements = opts.agreementsHandler; // before main.js captures the handlers
  if (opts.beforeLoad) opts.beforeLoad(env); // a spy that must see what main.js does at load
  const ctx = env.dom.getInternalVMContext();
  for (const f of ["content/badge.js", "content/main.js"]) vm.runInContext(fs.readFileSync(path.join(E.EXT, f), "utf8"), ctx, { filename: f });
  return {
    env, state, results, logs, logEntries, phases, updates, acks, sent, gets: () => gets,
    fire: (changes) => { for (const fn of listeners) fn(changes, "local"); },
    badge: () => { const b = env.document.getElementById("mgc-badge"); return b ? b.textContent : null; },
    badgeVisible: () => { const b = env.document.getElementById("mgc-badge"); return !!b && b.style.display !== "none"; },
    summary: () => env.document.getElementById("mgc-summary"),
    stop: () => env.win.close()
  };
}

(async () => {
  console.log("--- assertMayAct() inside a handler, before its click");
  {
    let calls = 0, clicks = 0;
    const t = boot({ handler: async (ctx) => { calls += 1; t.state.stop_requested = true; await ctx.assertMayAct(); clicks += 1; return { status: "done", message: "x" }; } });
    await until(() => t.results.length > 0, 2000);
    const r = t.results[0];
    ok(calls === 1 && clicks === 0 && r && r.status === "stopped" && r.runId === "r1", "stop requested before the click: handler refused, job reported stopped, no click", JSON.stringify(r));
    t.stop();
  }
  {
    let clicks = 0;
    const t = boot({ handler: async (ctx) => { t.state.run = { runId: "r2", live: false }; await ctx.assertMayAct(); clicks += 1; return { status: "done", message: "x" }; } });
    await until(() => t.results.length > 0, 2000);
    const r = t.results[0];
    ok(clicks === 0 && r && r.status === "stopped" && r.runId === "r1", "run replaced before the click: handler refused (StoppedError), reported under the old run id, no click", JSON.stringify(r));
    t.stop();
  }
  {
    let clicks = 0;
    const t = boot({ handler: async (ctx) => { t.env.dom.reconfigure({ url: MODEL_URL.replace("proj-one", "someone-else") }); await ctx.assertMayAct(); clicks += 1; return { status: "done", message: "x" }; } });
    await until(() => t.results.length > 0, 2000);
    const r = t.results[0];
    ok(clicks === 0 && r && r.status === "failed" && /tab shows project "someone-else" instead of the job's project "proj-one"/.test(r.message), "page project changed before the click: fatal, job failed naming both projects, no click", JSON.stringify(r));
    t.stop();
  }

  console.log("--- tick-level checks");
  {
    let calls = 0;
    const t = boot({ url: MODEL_URL.replace("proj-one", "someone-else"), handler: async () => { calls += 1; return null; } });
    await until(() => t.results.length > 0, 2000);
    const r = t.results[0];
    ok(calls === 0 && r && r.status === "failed" && /instead of the job's project/.test(r.message), "tab at another project (a fresh document, phase navigate): failed before any handler ran", JSON.stringify(r));
    t.stop();
  }

  console.log("--- (H1) one document, one job: a document that reported a job never acts for another, whatever its URL says");
  const STUDIO_HTML = '<!doctype html><html><head></head><body><vai-model-garden-call-to-action-button-stack><vertex-ai-open-generation-ai-studio-button><a> Open in Agent Studio </a></vertex-ai-open-generation-ai-studio-button></vai-model-garden-call-to-action-button-stack></body></html>';
  const pending = (projectId, modelSlug) => ({ projectId, modelSlug, status: "pending", phase: null, productId: null, agreeClicked: false });
  /** The worker's advance: job 1 becomes current in phase navigate while the tab is still on job 0's page. */
  const advance = (t) => {
    t.state.queue[1] = Object.assign({}, t.state.queue[1], { status: "running", phase: "navigate", startedAt: Date.now() });
    t.state.current = { jobIndex: 1, phase: "navigate" };
    t.fire({ current: { newValue: t.state.current } });
  };
  {
    // (i) the stale ENABLED model page (job 0 skipped) ticks against job 1 of the SAME project, another model:
    // the real handler must not report job 1 skipped from this page.
    const t = boot({ html: STUDIO_HTML, moreJobs: [pending("proj-one", "claude-sonnet-4-6")], modelReady: 2000 });
    await until(() => t.results.length === 1, 3000);
    ok(t.results[0] && t.results[0].jobIndex === 0 && t.results[0].status === "skipped", "job 0 (enabled page): skipped, reported from this document", JSON.stringify(t.results[0]));
    const phasesBefore = t.phases.length;
    advance(t);
    await sleep(1000);
    ok(t.results.length === 1 && t.phases.length === phasesBefore, "job 1 (same project, other model) in phase navigate: no second result within 1 s, no phase set (the stale page is not judged for it)", JSON.stringify(t.results));
    ok(/job 2\/2 · proj-one · claude-sonnet-4-6/.test(t.badge() || "") && /finished, waiting for the next job's page/.test(t.badge() || ""), "the badge names job 2 and says it waits for the next job's page", t.badge());
    // Even a phase past navigate on this document (which the worker never sets without a navigation) does not make it act.
    t.state.current = { jobIndex: 1, phase: "model" };
    t.fire({ current: { newValue: t.state.current } });
    await sleep(500);
    ok(t.results.length === 1 && t.phases.length === phasesBefore, "still nothing after the phase moved on: one document, one job", JSON.stringify(t.results));
    t.stop();
  }
  {
    // (ii) the stale model page where job 0 ended unverified after its Enable click (full run; the questionnaire
    // never opened and no enabled state showed): the handler must not click Enable on this page for job 1.
    const t = boot({ live: true, moreJobs: [pending("proj-one", "claude-sonnet-4-6")] });
    let clicks = 0; t.env.S.model.enableButton().addEventListener("click", () => { clicks += 1; });
    await until(() => t.results.length === 1, 3000);
    ok(clicks === 1 && t.results[0].status === "unverified" && /^Enable clicked but neither the questionnaire nor the enabled state appeared/.test(t.results[0].message), "job 0 (full run): Enable clicked once, unverified (no page change in jsdom)", JSON.stringify(t.results[0]) + " clicks=" + clicks);
    ok(t.updates.some((u) => u.enableClicked === true) && t.updates.some((u) => u.enableCommitted === true) && t.phases.includes("model_enable"), "the click was recorded before it was made, in phase model_enable, and committed at the end of the wait", JSON.stringify(t.updates) + " " + t.phases.join());
    advance(t);
    await sleep(1000);
    ok(clicks === 1 && t.results.length === 1, "job 1 (same project) in phase navigate: Enable is not clicked again for it, no result", `clicks=${clicks} ${JSON.stringify(t.results)}`);
    t.stop();
  }
  {
    // (iii) the real ticked Agreements page (run A) after job 0 ended dry-run: job 1 of the same project gets neither
    // a result ("no Marketplace product id") nor a phase from this document.
    const snapA = E.readSnapshot(E.findRun("A") || "", "05-agreements-checked");
    if (!snapA) skip("(H1) stale Agreements page against the next job", "recon dump not present");
    else {
      const project = new URL(snapA.url).searchParams.get("project");
      const t = boot({ html: snapA.html, forms: snapA.forms, url: snapA.url, job: { projectId: project, productId: "anthropic/anthropic-867.cloudpartnerservices.goog" }, moreJobs: [pending(project, "claude-sonnet-4-6")] });
      await until(() => t.results.length === 1, 4000);
      ok(t.results[0] && t.results[0].status === "dry-run", "job 0: dry-run on the ticked Agreements page", JSON.stringify(t.results[0]));
      const phasesBefore = t.phases.length;
      advance(t);
      await sleep(1000);
      ok(t.results.length === 1 && t.phases.length === phasesBefore, "job 1 (same project) in phase navigate: no result and no SET_PHASE from the stale Agreements page", JSON.stringify(t.results));
      ok(!t.logs.some((m) => /no Marketplace product id/.test(m)), "the stale page never judged the Agreements page for job 1", t.logs.filter((m) => /job 1/.test(m)).join(" | "));
      t.stop();
    }
  }
  {
    // (iv) control: a FRESH document (the navigation landed) for job 1 acts at once, with nothing reported before.
    let calls = 0;
    const t = boot({
      url: MODEL_URL.replace("claude-haiku-4-5", "claude-sonnet-4-6"),
      queue: [Object.assign(pending("proj-one", "claude-haiku-4-5"), { status: "skipped", phase: "finished", message: "skipped: already enabled" }), Object.assign(pending("proj-one", "claude-sonnet-4-6"), { status: "running", phase: "navigate", startedAt: Date.now() })],
      current: { jobIndex: 1, phase: "navigate" },
      handler: async () => { calls += 1; return { status: "dry-run", message: "x" }; }
    });
    await until(() => t.results.length === 1, 2000);
    ok(calls === 1 && t.results[0] && t.results[0].jobIndex === 1 && t.results[0].status === "dry-run", "control: the fresh document runs the handler for job 1 and reports it", JSON.stringify(t.results));
    t.stop();
  }
  {
    // (v) control: a fresh document at ANOTHER project than the job's (phase navigate, nothing reported) still fails the job.
    let calls = 0;
    const t = boot({ url: MODEL_URL.replace("proj-one", "proj-two"), moreJobs: [pending("proj-two", "claude-haiku-4-5")], handler: async () => { calls += 1; return null; } });
    await until(() => t.results.length === 1, 2000);
    ok(calls === 0 && t.results[0] && t.results[0].jobIndex === 0 && /tab shows project "proj-two" instead of the job's project/.test(t.results[0].message), "control: a fresh document on the wrong project fails the job as before", JSON.stringify(t.results));
    t.stop();
  }
  {
    let calls = 0;
    const t = boot({ workerTab: false, handler: async () => { calls += 1; return null; } });
    await sleep(300);
    ok(calls === 0 && t.results.length === 0 && t.badge() === null, "not the worker tab: no handler call, no result, no badge");
    t.stop();
  }

  console.log("--- (T3) a document is tied to the job it first saw: it never acts for a later job, even when it reported nothing");
  {
    // The model handler returns null (the flow continues on the next page) but the page never changes, so this
    // document reports nothing for job 0: the worker's watchdog ends it and advances to job 1 of the SAME project.
    // Before 0.5.0 the H1 guard looked only at jobs this document had reported, so this stale page ran job 1's
    // handler on job 0's page (the 0.4.0 review's probe); now the document acts only for the job it was created for.
    let calls = 0; const jobsSeen = [];
    const t = boot({ moreJobs: [pending("proj-one", "claude-sonnet-4-6")], handler: async (ctx) => { calls += 1; jobsSeen.push(ctx.jobIndex); return null; } });
    await until(() => calls === 1, 2000);
    await sleep(200);
    ok(calls === 1 && jobsSeen[0] === 0 && t.results.length === 0, "job 0: the handler ran once and returned null; nothing reported (the job waits for the watchdog)", `calls=${calls} ${JSON.stringify(t.results)}`);
    const phasesBefore = t.phases.length;
    t.state.queue[0] = Object.assign({}, t.state.queue[0], { status: "failed", phase: "finished", message: "timeout: no result within 10 minutes in phase model" });
    advance(t);
    await sleep(600);
    ok(calls === 1 && t.results.length === 0 && t.phases.length === phasesBefore, "job 1 (same project, other model) in phase navigate, this document never reported job 0: no handler call, no phase, no result for job 1", `calls=${calls} jobs=${JSON.stringify(jobsSeen)} ${JSON.stringify(t.results)}`);
    ok(/job 2\/2 · proj-one · claude-sonnet-4-6/.test(t.badge() || "") && /finished, waiting for the next job's page/.test(t.badge() || ""), "the badge names job 2 and says it waits for the next job's page", t.badge());
    t.state.current = { jobIndex: 1, phase: "model" };
    t.fire({ current: { newValue: t.state.current } });
    await sleep(300);
    ok(calls === 1 && t.results.length === 0, "still nothing after the phase moved on: the document stays tied to job 0", `calls=${calls}`);
    t.stop();
  }
  {
    // the same on the real ticked Agreements page (run A): job 0 is left unreported in a live run whose
    // Agreements handler is replaced by one that never reports; job 1 of the same project must get neither
    // a result ("no Marketplace product id") nor a phase nor an Agree click from it.
    const snapT3 = E.readSnapshot(E.findRun("A") || "", "05-agreements-checked");
    if (!snapT3) skip("(T3) stale unreported Agreements page against the next job", "recon dump not present");
    else {
      const project = new URL(snapT3.url).searchParams.get("project");
      let agreeCalls = 0; const jobsSeen = [];
      const t = boot({ html: snapT3.html, forms: snapT3.forms, url: snapT3.url, live: true, job: { projectId: project, productId: "anthropic/anthropic-867.cloudpartnerservices.goog" }, moreJobs: [pending(project, "claude-sonnet-4-6")],
        agreementsHandler: async (ctx) => { agreeCalls += 1; jobsSeen.push(ctx.jobIndex); return null; } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => agreeCalls === 1, 3000);
      await sleep(200);
      ok(agreeCalls === 1 && jobsSeen[0] === 0 && t.results.length === 0 && clicks === 0, "job 0: the (stubbed) Agreements handler ran once and reported nothing", `calls=${agreeCalls}`);
      const phasesBefore = t.phases.length;
      t.state.queue[0] = Object.assign({}, t.state.queue[0], { status: "failed", phase: "finished", message: "timeout: no result within 10 minutes in phase agreements" });
      advance(t);
      await sleep(1000);
      ok(agreeCalls === 1 && t.results.length === 0 && t.phases.length === phasesBefore && clicks === 0 && !t.logs.some((m) => /job 1:.*(Marketplace product id|model page is for)/.test(m)),
        "job 1 (same project) in phase navigate, LIVE: the stale unreported page runs no handler for it and gives it no result, no phase and no click (the 0.4.0 review's probe (a))", `calls=${agreeCalls} jobs=${JSON.stringify(jobsSeen)} ${JSON.stringify(t.results)} clicks=${clicks} ${t.logs.filter((m) => /job 1/.test(m)).join(" | ")}`);
      t.stop();
    }
  }

  console.log("--- (T4) a project that never renders a model page fails after the model-page wait, naming the project");
  {
    // The console left the model page's URL for a page the extension does not know (an error page, a dropped
    // route): in phase navigate the job fails after model_ready_ms instead of waiting for the ten-minute watchdog.
    const t = boot({ url: "https://console.cloud.google.com/welcome?project=proj-one", html: "<!doctype html><html><head></head><body><h1>Welcome</h1></body></html>", modelReady: 600 });
    const t0 = Date.now();
    await until(() => t.results.length > 0, 3000);
    const r = t.results[0]; const ms = Date.now() - t0;
    ok(r && r.jobIndex === 0 && r.status === "failed" && ms >= 600 && ms < 2500 && /the console did not show a model page for project "proj-one" within 1 s of the navigation \(the tab shows \/welcome\): the project may not exist, you may lack access to it, or the ID may be misspelt/.test(r.message),
      "unknown console page in phase navigate: failed after model_ready_ms with a message naming the project and the path", `${JSON.stringify(r)} ${ms} ms`);
    ok(t.phases.length === 0, "no phase was set (no handler ran)", JSON.stringify(t.phases));
    t.stop();
  }
  {
    // control: an unknown page in a later phase (the flow already started on this document) is left to the
    // handlers' own waits and the watchdog, as before.
    const t = boot({ url: "https://console.cloud.google.com/welcome?project=proj-one", html: "<!doctype html><html><head></head><body><h1>Welcome</h1></body></html>", modelReady: 300, current: { jobIndex: 0, phase: "questionnaire" } });
    await sleep(900);
    ok(t.results.length === 0, "control: an unknown page in phase questionnaire reports nothing (not a navigation that never landed)", JSON.stringify(t.results));
    t.stop();
  }
  {
    // The URL stays the model page's but nothing of the model page renders (the console's error page at the same
    // URL): the real handler's wait names the project; retried like any timeout, so the job ends with "gave up".
    const t = boot({ html: "<!doctype html><html><head></head><body><h1>You don't have permission to access this resource</h1></body></html>", modelReady: 500 });
    await until(() => t.results.length > 0, 5000);
    const r = t.results[0];
    ok(r && r.status === "failed" && /gave up on model page after 3 attempts: the model page for project "proj-one" showed neither an Enable button nor the enabled state within 1 s and rendered no model page content at all: the project may not exist, you may lack access to it, or the ID may be misspelt/.test(r.message),
      "model URL with no model page content: after three model-page waits the job fails naming the project (not the bare timeout text)", JSON.stringify(r));
    t.stop();
  }
  {
    // control: the plain model page (the Enable button present) keeps the bare timeout wording when the click
    // leads nowhere, and an enabled page is skipped as before (covered above); here only the wording.
    const t = boot({ html: '<!doctype html><html><head></head><body><vai-model-garden-call-to-action-button-stack></vai-model-garden-call-to-action-button-stack></body></html>', modelReady: 300 });
    await until(() => t.results.length > 0, 4000);
    const r = t.results[0];
    ok(r && r.status === "failed" && /gave up on model page after 3 attempts: timed out after 300 ms waiting for Enable button \(enabled, no dialog\) or enabled state/.test(r.message),
      "control: the model page's stack present but no Enable button yet: the bare timeout wording (a slow page, not an unreachable project)", JSON.stringify(r));
    t.stop();
  }

  console.log("--- an idle tab does not poll storage; storage.onChanged wakes it");
  {
    let calls = 0;
    const t = boot({ running: false, handler: async () => { calls += 1; return null; } });
    await sleep(300);
    const idle = t.gets();
    ok(idle === 1 && calls === 0 && t.badge() === null, "no run: one storage read at load, then none in 300 ms at a 20 ms poll (no handler, no badge)", `gets=${idle}`);
    t.state.running = true;
    t.fire({ running: { oldValue: false, newValue: true } });
    await until(() => calls === 1, 2000);
    await sleep(200);
    const active = t.gets();
    ok(calls === 1 && active > idle + 3, "onChanged(running) wakes the tab: the handler runs and polling resumes", `gets=${active}`);
    t.state.running = false;
    await sleep(200);
    const stopped = t.gets();
    await sleep(300);
    ok(t.gets() === stopped && stopped - active < 30, "once the run is over the polling stops again", `gets after stop=${stopped}, 300 ms later=${t.gets()}`);
    t.stop();
  }
  {
    const t = boot({ workerTab: false, handler: async () => null });
    await sleep(300);
    ok(t.gets() === 1, "a run in another tab: this tab reads storage once (WHOAMI says no) and does not poll", `gets=${t.gets()}`);
    t.stop();
  }

  console.log("--- the end-of-run summary in the badge: shown after a finished run until OK, keyed by the run id");
  {
    const jobs = (n) => Array.from({ length: n }, (_, i) => ({ projectId: `proj-${i + 1}`, modelSlug: "claude-haiku-4-5", status: i === 0 ? "dry-run" : i === 1 ? "skipped" : "failed", message: i === 0 ? "dry run: stopped on the Agreements page" : i === 1 ? "skipped: already enabled" : "boom" }));
    const finished = (n, ack) => ({ running: false, current: null, queue: jobs(n), run: { runId: "r1", live: false, finishedAt: 1, reason: "all jobs processed" }, summary: { runId: "r1", tabId: 100, reason: "all jobs processed", ack }, handler: async () => null });
    // (a) a finished run with 14 jobs: the summary panel renders in the badge with counts, 12 lines, "and 2 more" and OK.
    let t = boot(finished(14, false));
    t.fire({ running: { oldValue: true, newValue: false } });
    await until(() => t.summary() !== null, 2000);
    const badge = t.badge() || "";
    ok(t.summary() !== null && t.badgeVisible(), "the summary panel is in the badge after a finished run (no run active)");
    ok(/^MG Clicker: run all jobs processed · 14 job\(s\)\ndone 0 · dry-run 1 · skipped 1 · skipped-by-you 0 · not-enabled 0 · failed 12 · unverified 0 · stopped 0/.test(badge), "the badge text carries the reason, the job count and the eight counts", badge);
    const lines = Array.from(t.env.document.querySelectorAll("#mgc-summary .mgc-summary-line")).map((l) => l.textContent);
    ok(lines.length === 12 && t.env.document.querySelector("#mgc-summary .mgc-summary-more").textContent === "and 2 more", "twelve per-job lines, then \"and 2 more\"", `${lines.length}`);
    ok(lines[0] === "proj-1 · claude-haiku-4-5 · dry-run · dry run: stopped on the Agreements page" && lines[1] === "proj-2 · claude-haiku-4-5 · skipped · skipped: already enabled", "each line: project, model, status, message", lines.slice(0, 2).join(" | "));
    const okBtn = t.env.document.querySelector('#mgc-summary button[data-action="ok"]');
    ok(okBtn && okBtn.textContent === "OK" && t.env.document.getElementById("mgc-summary").style.pointerEvents === "auto", "an OK button; the summary takes pointer events");
    // (b) a storage change that keeps the record pending (a route change's tick) re-renders without duplicating or hiding it.
    t.fire({ current: { newValue: null } });
    await sleep(100);
    ok(t.env.document.querySelectorAll("#mgc-summary").length === 1 && t.summary() !== null, "another tick keeps one summary panel (idempotent)");
    // (c) OK: the content script sends mgc:summary-ack with the run id; once storage says ack, the badge hides.
    okBtn.click();
    await until(() => t.acks.length === 1, 1000);
    ok(t.acks.length === 1 && t.acks[0].runId === "r1" && t.summary() === null, "OK sends mgc:summary-ack { runId } and closes the panel", JSON.stringify(t.acks));
    t.fire({ summary_ack: { newValue: t.state.summary_ack } });
    await sleep(100);
    ok(t.summary() === null && !t.badgeVisible(), "with ack true in storage the badge is hidden and stays hidden");
    t.stop();
    // (d) the flag survives a reload: a fresh document (this script loaded again) with the record still pending shows it at its first tick.
    t = boot(finished(2, false));
    await until(() => t.summary() !== null, 2000);
    ok(t.summary() !== null && /2 job\(s\)/.test(t.badge() || "") && t.env.document.querySelectorAll("#mgc-summary .mgc-summary-line").length === 2 && !t.env.document.querySelector("#mgc-summary .mgc-summary-more"), "a fresh document with the record pending shows the summary at load (two lines, no \"more\")", t.badge());
    // (e) Start: the worker clears the record and a new run begins; the summary is gone, the running badge replaces it.
    t.state.summary_ack = null;
    t.state.running = true; t.state.run = { runId: "r2", live: false }; t.state.current = { jobIndex: 0, phase: "navigate" };
    t.state.queue = [{ projectId: "proj-one", modelSlug: "claude-haiku-4-5", status: "running", phase: "navigate" }];
    t.fire({ running: { newValue: true } });
    await until(() => t.summary() === null && /job 1\/1/.test(t.badge() || ""), 2000);
    ok(t.summary() === null && /MG Clicker \[DRY RUN\] job 1\/1/.test(t.badge() || ""), "Start cleared the record: the summary is gone and the running badge shows", t.badge());
    t.stop();
    // (f) controls: an acknowledged record, a record for another run, or a tab that is not the one the run used: no summary.
    t = boot(finished(2, true)); await sleep(250);
    ok(t.summary() === null && !t.badgeVisible(), "control: an acknowledged record shows nothing");
    t.stop();
    t = boot(Object.assign(finished(2, false), { summary: { runId: "other", tabId: 100, ack: false } })); await sleep(250);
    ok(t.summary() === null, "control: a record for another run id shows nothing");
    t.stop();
    t = boot(Object.assign(finished(2, false), { workerTab: false })); await sleep(250);
    ok(t.summary() === null && !t.badgeVisible(), "control: a tab the worker does not name shows nothing");
    t.stop();
  }

  console.log("--- a cleared Enable APIs dialog resets `handled` so the page handler runs again");
  {
    let calls = 0, dialogClicks = 0;
    const t = boot({ handler: async () => { calls += 1; return null; } });
    await until(() => calls === 1, 2000);
    await sleep(150);
    ok(calls === 1, "handler ran once and is then skipped on later ticks (handled)", calls);
    t.env.document.body.insertAdjacentHTML("beforeend", API_DIALOG);
    for (const b of t.env.D.qa("mat-dialog-container button")) b.addEventListener("click", () => { dialogClicks += 1; t.env.D.q(".cdk-overlay-container").remove(); });
    await until(() => calls === 2, 2000);
    ok(dialogClicks === 1 && calls === 2, "dialog cleared with one Enable click, then the handler ran again", `dialogClicks=${dialogClicks} calls=${calls}`);
    ok(t.logs.some((m) => /"Enable APIs" dialog closed/.test(m)), "dialog handling was logged");
    ok(t.results.length === 0, "no result reported (the flow continues)");
    t.stop();
  }

  console.log("--- attempts and error routing");
  {
    let calls = 0;
    const t = boot({ handler: async () => { calls += 1; throw new Error(`boom ${calls}`); } });
    await until(() => t.results.length > 0, 3000);
    const r = t.results[0];
    ok(calls === t.env.K.MAX_ATTEMPTS_PER_PAGE && r && r.status === "failed" && new RegExp(`gave up on model page after ${t.env.K.MAX_ATTEMPTS_PER_PAGE} attempts: boom ${calls}`).test(r.message),
      `non-fatal errors: ${t.env.K.MAX_ATTEMPTS_PER_PAGE} attempts, then failed naming the page and the last error`, JSON.stringify(r) + " calls=" + calls);
    ok(t.logs.filter((m) => /model attempt \d+ failed: boom/.test(m)).length === calls, "each failed attempt was logged with its error");
    t.stop();
  }
  {
    let calls = 0;
    const t = boot({ handler: async () => { calls += 1; throw new t.env.D.FatalError("cannot continue"); } });
    await until(() => t.results.length > 0, 2000);
    await sleep(100);
    const r = t.results[0];
    ok(calls === 1 && r && r.status === "failed" && r.message === "cannot continue" && t.results.length === 1, "a fatal error ends the job at once with its message, no retry, reported once", JSON.stringify(t.results) + " calls=" + calls);
    t.stop();
  }
  {
    const t = boot({ handler: async () => ({ status: "skipped", message: "skipped: already enabled" }) });
    await until(() => t.results.length > 0, 2000);
    await sleep(100);
    ok(t.results.length === 1 && t.results[0].status === "skipped" && t.results[0].jobIndex === 0, "a handler result is reported exactly once (reported dedupe)", JSON.stringify(t.results));
    ok(/finished, waiting for next job/.test(t.badge() || ""), "badge shows the finished state", t.badge());
    t.stop();
  }

  console.log("--- (T7) a thrown handler error is an error-level log line; a timeout stays a warning; the loop's own catch reports at error level");
  {
    let calls = 0;
    const t = boot({ handler: async () => { calls += 1; if (calls === 1) throw new TypeError("Cannot read properties of null (reading 'click')"); throw new t.env.D.TimeoutError("Enable button", 300); } });
    await until(() => t.results.length > 0, 3000);
    const errs = t.logEntries.filter((e) => /model attempt 1 failed: Cannot read properties of null/.test(e.msg));
    const warns = t.logEntries.filter((e) => /model attempt [23] failed: timed out after 300 ms waiting for Enable button/.test(e.msg));
    ok(errs.length === 1 && errs[0].level === "error", "(T7) a handler that throws a TypeError: its attempt line is logged at level error (the run log, the Runs page and the dry-run check see it)", JSON.stringify(errs));
    ok(warns.length === 2 && warns.every((e) => e.level === "warn") && t.results[0].status === "failed", "(T7) a handler that times out: the attempt line stays a warning (a slow page, retried), the job still fails after three attempts", JSON.stringify(warns));
    t.stop();
  }
  {
    // The loop's own catch (tick): a storage read that throws is neither a handler nor a dialog error. It is
    // reported at error level into the run log and with console.error into the browser console (a SEVERE
    // entry the dry-run harness fails on), and the loop goes on at the next tick.
    let calls = 0; let thrown = false;
    const t = boot({ handler: async () => { calls += 1; return null; } });
    const consoleErrors = [];
    t.env.win.console.error = (...a) => consoleErrors.push(a.map((x) => (x && x.message) || String(x)).join(" "));
    await until(() => calls === 1, 2000);
    const realGet = t.env.win.chrome.storage.local.get;
    t.env.win.chrome.storage.local.get = async (keys) => { if (!thrown) { thrown = true; throw new Error("storage exploded"); } return realGet(keys); };
    await until(() => t.logEntries.some((e) => /tick error: storage exploded/.test(e.msg)), 2000);
    const line = t.logEntries.find((e) => /tick error: storage exploded/.test(e.msg));
    ok(line && line.level === "error" && line.msg === "tick error: storage exploded", "(T7) an exception the loop did not route (a storage read that threw) is an error-level run-log line", JSON.stringify(line));
    ok(consoleErrors.some((m) => /\[MG Clicker\] tick error/.test(m) && /storage exploded/.test(m)), "(T7) and a console.error with the [MG Clicker] prefix (a SEVERE browser console entry)", consoleErrors.join(" | "));
    await sleep(200);
    ok(thrown && t.results.length === 0 && t.badgeVisible(), "(T7) the loop went on after it: no result, the badge still shows", `results=${t.results.length}`);
    t.stop();
  }

  console.log("--- (T6) a known page's shell under a URL path the extension does not know: a clean halt naming the page and the path, nothing clicked");
  {
    const MOVED_URL = "https://console.cloud.google.com/vertex-ai/publishers/anthropic/model-garden/claude-haiku-4-5?project=proj-one";
    let calls = 0;
    const t = boot({ url: MOVED_URL, handler: async () => { calls += 1; return null; }, modelReady: 5000 });
    let clicks = 0; t.env.S.model.enableButton().addEventListener("click", () => { clicks += 1; });
    const t0 = Date.now();
    await until(() => t.results.length > 0, 3000);
    const r = t.results[0]; const ms = Date.now() - t0;
    ok(calls === 0 && clicks === 0 && r && r.status === "failed" && ms >= 500 && ms < 2500 && /^the tab shows the model page \(its shell component is rendered\) at a URL path the extension does not know \(\/vertex-ai\/publishers\/anthropic\/model-garden\/claude-haiku-4-5\): either the tab was navigated by hand or the console changed its URL paths \(the path constants in common\/constants\.js; see docs\/MAINTENANCE\.md\); nothing was clicked$/.test(r.message),
      "(T6) the model page's shell at a moved URL: failed after two polls (not the ten-minute watchdog, not model_ready_ms) naming the page and the path; no handler ran, Enable not clicked", `${JSON.stringify(r)} ${ms} ms calls=${calls} clicks=${clicks}`);
    ok(t.phases.length === 0, "(T6) no phase was set", JSON.stringify(t.phases));
    t.stop();
  }
  {
    // control: a shell that is gone again after one poll (a route change's leftovers) is not judged.
    const t = boot({ url: "https://console.cloud.google.com/vertex-ai/publishers/anthropic/model-garden/claude-haiku-4-5?project=proj-one", handler: async () => null, modelReady: 5000 });
    setTimeout(() => { const stack = t.env.D.q("vai-model-garden-call-to-action-button-stack"); if (stack) stack.remove(); }, 100);
    await sleep(1200);
    ok(t.results.length === 0, "(T6) control: a shell that disappears within a poll is not judged (no result within 1.2 s)", JSON.stringify(t.results));
    t.stop();
  }

  console.log("--- timing from storage, timing marks, badge and the mirrored step line");
  {
    const t = boot({
      timing: { model_ready_ms: 1500, poll_ms: 60, confirm_ms: 2000 },
      job: { startedAt: Date.now() - 5000 },
      moreJobs: [{ projectId: "proj-two", modelSlug: "claude-opus-4-6", status: "pending", phase: null }],
      handler: async (ctx) => { ctx.mark("action started: pretend"); await t.env.D.waitFor(() => false, { timeout: 250, what: "a thing that never comes" }).catch(() => {}); ctx.step("doing the thing"); return null; }
    });
    await until(() => t.logs.some((m) => /model page detected/.test(m)), 2000);
    ok(t.env.K.TIMEOUTS.MODEL_READY === 1500 && t.env.K.URL_POLL_MS === 60 && t.env.K.TIMEOUTS.CONFIRM === 2000, "stored timing applied to the live constants (model_ready_ms, poll_ms, confirm_ms)", JSON.stringify([t.env.K.TIMEOUTS.MODEL_READY, t.env.K.URL_POLL_MS]));
    ok(t.env.K.TIMEOUTS.NAV === t.env.K.TIMING_DEFAULTS.nav_ms && t.env.K.TIMING_DEFAULTS.nav_ms === 45000, "a key missing from the stored timing takes the constant's default (nav_ms 45000)", t.env.K.TIMEOUTS.NAV);
    const detected = t.logs.find((m) => /model page detected/.test(m));
    ok(/^job 0: model page detected at \+\d+ ms$/.test(detected) && parseInt(detected.match(/\+(\d+) ms/)[1], 10) >= 5000, "page detected mark carries +ms since the job started", detected);
    await until(() => t.updates.some((u) => /waiting for a thing that never comes/.test(u.step || "")), 1000);
    const badge = t.badge() || "";
    ok(/MG Clicker \[DRY RUN\] job 1\/2 · proj-one · claude-haiku-4-5 · 00:0\d/.test(badge), "badge line 1: mode, job N of M, project, model, elapsed", badge);
    ok(/step: waiting for a thing that never comes · \d s \/ 0 s/.test(badge), "badge line 2: the current step with elapsed / timeout, rendered the instant the wait started", badge);
    ok(/then: stop before Enable \(dry run\) · next job: proj-two · claude-opus-4-6/.test(badge), "badge line 3: the plan and the next job", badge);
    ok(t.updates.some((u) => u.step === "waiting for a thing that never comes"), "the wait was mirrored into the job record as its step", JSON.stringify(t.updates));
    await until(() => t.updates.some((u) => u.step === "doing the thing"), 1000);
    ok(t.updates.some((u) => u.step === "doing the thing"), "a named action is mirrored too", JSON.stringify(t.updates));
    ok(t.logs.some((m) => /^job 0: action started: pretend at \+\d+ ms$/.test(m)), "action marks are stamped with +ms", t.logs.join(" | "));
    t.stop();
  }
  {
    const t = boot({ handler: async () => null });
    await until(() => t.logs.some((m) => /model page detected/.test(m)), 2000);
    ok(t.env.K.TIMEOUTS.MODEL_READY === 300, "no stored timing: the constants stay as they are", t.env.K.TIMEOUTS.MODEL_READY);
    t.stop();
  }

  console.log("--- the real ticked Agreements page through the loop (run A, 05-agreements-checked)");
  const snap = E.readSnapshot(E.findRun("A") || "", "05-agreements-checked");
  if (!snap) skip("loop on 05-agreements-checked", "recon dump not present");
  else {
    const project = new URL(snap.url).searchParams.get("project");
    const PRODUCT = "anthropic/anthropic-867.cloudpartnerservices.goog";
    {
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url, live: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => t.results.length > 0, 4000);
      const r = t.results[0];
      ok(clicks === 1 && t.updates.some((u) => u.agreeClicked === true) && r && r.status === "unverified" && /Agree clicked but no confirmation/.test(r.message), "live, every condition met: one Agree click, recorded first, unverified (no dialog in a dump)", JSON.stringify(r) + " clicks=" + clicks);
      ok(t.phases.join() === "agreements" && t.logs.some((m) => /LIVE: clicking Agree/.test(m)), "phase set and the click logged as LIVE");
      t.stop();
    }
    {
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url.replace(/\?project=.*$/, ""), live: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => t.results.length > 0, 4000);
      const r = t.results[0];
      ok(clicks === 0 && r && r.status === "failed" && /not the job's Agreements page/.test(r.message) && /not the job's project/.test(r.message), "live, console stripped ?project=: no click, failed with the reason", JSON.stringify(r) + " clicks=" + clicks);
      t.stop();
    }
  }

  console.log("--- (S2/S9) the page loop with step-by-step on, on the real ticked Agreements page (run A, 05-agreements-checked)");
  if (!snap) skip("step-by-step loop on 05-agreements-checked", "recon dump not present");
  else {
    const project = new URL(snap.url).searchParams.get("project");
    const PRODUCT = "anthropic/anthropic-867.cloudpartnerservices.goog";
    const API_OPEN = '<div class="cdk-overlay-container" id="api"><mat-dialog-container role="dialog"><apis-enabler><h1 matdialogtitle> Enable APIs </h1><div matdialogcontent>The Agent Platform API must be enabled to use this page.</div><div matdialogactions><button> Cancel </button><button> Enable </button></div></apis-enabler></mat-dialog-container></div>';
    const ERROR_OPEN = '<div class="cdk-overlay-container" id="err"><mat-dialog-container role="dialog" aria-label="Error dialog"><h1 matdialogtitle>Something went wrong</h1><div matdialogcontent>Could not load billing accounts.</div></mat-dialog-container></div>';
    const panel = (t) => t.env.document.getElementById("mgc-panel");
    const cont = (t) => t.env.document.querySelector('#mgc-panel button[data-action="continue"]');
    {
      // (S2) the "Enable APIs" dialog opens during the wait, then a trusted Continue: cleared, one Agree click, not failed.
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url, live: true, stepByStep: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => panel(t) !== null, 4000);
      ok(panel(t) !== null && cont(t) !== null && t.phases.join() === "agreements,awaiting_confirmation(agree)" && t.results.length === 0, "live + step-by-step: the loop shows the Agree panel and sets awaiting_confirmation(agree)", t.phases.join());
      ok(/waiting for your confirmation before Agree/.test(t.badge() || "") && t.updates.some((u) => u.step === "waiting for your confirmation before Agree"), "the badge and the mirrored step say it waits", t.badge());
      t.env.document.body.insertAdjacentHTML("beforeend", API_OPEN);
      let enableClicks = 0;
      for (const b of t.env.D.qa("#api button")) b.addEventListener("click", () => { if (t.env.D.text(b) === "Enable") { enableClicks += 1; t.env.document.getElementById("api").remove(); } });
      await until(() => enableClicks === 1 && !t.env.document.getElementById("api"), 2000);
      await sleep(100);
      ok(enableClicks === 1 && panel(t) !== null && cont(t) && cont(t).disabled === false && t.results.length === 0, 'the "Enable APIs" dialog during the wait: cleared from the wait (one Enable click), panel re-shown with Continue enabled, job not failed', `enableClicks=${enableClicks} results=${JSON.stringify(t.results)}`);
      ok(t.logs.some((m) => /"Enable APIs" dialog opened while waiting for your confirmation; clearing it/.test(m)) && t.logs.some((m) => /confirmation panel shown again before Agree/.test(m)), "both steps logged", t.logs.join(" | "));
      E.trustedClick(cont(t));
      await until(() => t.results.length > 0, 4000);
      const r = t.results[0];
      ok(clicks === 1 && r && r.status === "unverified" && /Agree clicked but no confirmation/.test(r.message) && t.updates.some((u) => u.agreeClicked === true), "a trusted Continue after the cleared dialog: one Agree click, recorded, unverified (no dialog in a dump)", JSON.stringify(r) + " clicks=" + clicks);
      ok(t.phases.join() === "agreements,awaiting_confirmation(agree),agreements" && t.logs.some((m) => /LIVE: clicking Agree/.test(m)), "phase set back before the click, click logged as LIVE", t.phases.join());
      t.stop();
    }
    {
      // (S2/S9) an error dialog opens during the wait: Continue disabled, the job keeps waiting; a Stop in storage ends the loop with stopped.
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url, live: true, stepByStep: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => panel(t) !== null, 4000);
      t.env.document.body.insertAdjacentHTML("beforeend", ERROR_OPEN);
      await until(() => cont(t) && cont(t).disabled === true, 2000);
      const note = t.env.document.querySelector("#mgc-panel .mgc-panel-note");
      ok(cont(t).disabled === true && note && /A console dialog is open: Something went wrong: Could not load billing accounts\./.test(note.textContent) && t.results.length === 0, "an error dialog during the wait: Continue disabled, dialog named in the panel, job still waiting (not failed)", note && note.textContent);
      E.trustedClick(cont(t));
      await sleep(150);
      ok(t.results.length === 0 && clicks === 0 && !t.updates.some((u) => u.agreeClicked), "a trusted Continue while the dialog is open reaches no guard: no click, no record, no result", JSON.stringify(t.results));
      t.state.stop_requested = true;
      t.fire({ stop_requested: { oldValue: false, newValue: true } });
      await until(() => t.results.length > 0, 4000);
      ok(t.results.length === 1 && t.results[0].status === "stopped" && clicks === 0 && panel(t) === null, "Stop written to storage during the wait: the loop reports stopped, no click, panel closed", JSON.stringify(t.results));
      t.stop();
    }
    {
      // (S3) dry run with step-by-step: the Next job / Stop panel; Stop ends the job dry-run with stopAfter.
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url, live: false, stepByStep: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => panel(t) !== null, 4000);
      const names = Array.from(t.env.document.querySelectorAll("#mgc-panel button")).map((b) => b.textContent);
      ok(names.join("/") === "Next job/Stop" && t.phases.join() === "agreements,awaiting_confirmation(next-job)" && t.results.length === 0, "dry run + step-by-step: the loop shows the Next job / Stop panel and the job waits", names.join("/") + " " + t.phases.join());
      ok(/then: tick the terms checkbox, then wait for your Next job or Stop \(dry run\)/.test(t.badge() || ""), "the badge plan names the wait", t.badge());
      t.env.document.querySelector('#mgc-panel button[data-action="stop"]').click();
      await until(() => t.results.length > 0, 4000);
      const r = t.results[0];
      ok(r && r.status === "dry-run" && /checkbox ticked; Agree was not clicked; you stopped the run here/.test(r.message) && r.stopAfter === true && clicks === 0, "Stop on the dry-run panel: the job is reported dry-run with stopAfter, Agree never clicked", JSON.stringify(r));
      ok(t.logs.some((m) => /job 0 -> dry-run: .* \(run stops after this job\)/.test(m)), "the report log says the run stops after this job", t.logs.join(" | "));
      t.stop();
    }
    {
      // (T11) step_by_step flipped in storage while the Agree panel waits (the UI lock refuses it; devtools can):
      // nothing clicks by itself, the panel keeps waiting, and a trusted Continue then clicks Agree exactly once.
      const t = boot({ html: snap.html, forms: snap.forms, url: snap.url, live: true, stepByStep: true, job: { projectId: project, productId: PRODUCT } });
      let clicks = 0; t.env.S.agreements.agreeButton().addEventListener("click", () => { clicks += 1; });
      await until(() => panel(t) !== null, 4000);
      ok(panel(t) !== null && t.results.length === 0 && clicks === 0, "(T11) live + step-by-step: the Agree panel waits");
      t.state.settings.step_by_step = false;
      await sleep(700);
      ok(clicks === 0 && t.results.length === 0 && panel(t) !== null && !t.updates.some((u) => u.agreeClicked), "(T11) step_by_step flipped to false in storage mid-wait: the panel still waits, no click, nothing recorded, no result", `clicks=${clicks} ${JSON.stringify(t.results)}`);
      E.trustedClick(cont(t));
      await until(() => t.results.length > 0, 4000);
      const r = t.results[0];
      ok(clicks === 1 && r && r.status === "unverified" && /Agree clicked but no confirmation/.test(r.message) && t.updates.filter((u) => u.agreeClicked === true).length === 1, "(T11) a trusted Continue then clicks Agree exactly once, recorded first (one click at most, the right wording)", `${JSON.stringify(r)} clicks=${clicks}`);
      t.stop();
    }
  }

  console.log("--- (0.8.0) blockers in the loop: a permission error or an extra consent control ends the job at once, nothing clicked");
  {
    // (a) the tick-level check: a permission snackbar on the model page, the handler never runs.
    let calls = 0;
    const html = MODEL_HTML.replace("</body>", '<div class="cdk-overlay-container"><mat-snack-bar-container><simple-snack-bar>You do not have permission to enable this model (requires the Vertex AI User role).</simple-snack-bar></mat-snack-bar-container></div></body>');
    const t = boot({ html, handler: async () => { calls += 1; return null; } });
    await until(() => t.results.length > 0, 2000);
    const r = t.results[0];
    ok(calls === 0 && r && r.status === "failed" && r.message === "missing permission: You do not have permission to enable this model (requires the Vertex AI User role).", "(a) a permission snackbar: failed with \"missing permission: <excerpt>\" before any handler ran", JSON.stringify(r));
    t.stop();
  }
  {
    // (b) the real model handler waits on a disabled Enable (model_ready 5 s); a consent dialog opens at +300 ms:
    // the wait ends at once (no timeout), the job fails naming it, Enable is never clicked.
    const html = MODEL_HTML.replace("<button> Enable </button>", '<button aria-disabled="true" class="mat-mdc-button-disabled"> Enable </button>');
    const t = boot({ html, modelReady: 5000 });
    let clicks = 0; t.env.S.model.enableButton().addEventListener("click", () => { clicks += 1; });
    const t0 = Date.now();
    setTimeout(() => t.env.document.body.insertAdjacentHTML("beforeend", '<div class="cdk-overlay-container"><mat-dialog-container role="dialog"><h1 matdialogtitle>Safety Addendum</h1><mat-checkbox><label><input type="checkbox"> By checking this box, you agree to the addendum</label></mat-checkbox></mat-dialog-container></div>'), 300);
    await until(() => t.results.length > 0, 4000);
    const r = t.results[0];
    const ms = Date.now() - t0;
    ok(r && r.status === "failed" && /^extra consent required, not supported \(mat-dialog-container\): "Safety Addendum": By checking this box, you agree to the addendum; nothing in it was clicked/.test(r.message) && clicks === 0 && ms < 1500,
      `(b) a consent dialog during the model page's Enable wait: failed at once (${ms} ms, model_ready 5 s), naming the title and text, Enable never clicked`, `${JSON.stringify(r)} ${ms} ms`);
    ok(!t.logEntries.some((l) => l.level === "error"), "(b) no error-level log line (a blocker is a result, not a bug)", JSON.stringify(t.logEntries.filter((l) => l.level === "error")));
    t.stop();
  }
  {
    // (c) control: the known "Enable APIs" dialog is still cleared (its Enable clicked), not treated as a blocker.
    let calls = 0;
    const t = boot({ html: MODEL_HTML.replace("</body>", API_DIALOG + "</body>"), handler: async () => { calls += 1; return { status: "dry-run", message: "x" }; } });
    let enable = 0;
    for (const b of t.env.D.qa("mat-dialog-container button")) b.addEventListener("click", () => { if (t.env.D.text(b) === "Enable") { enable += 1; t.env.D.q(".cdk-overlay-container").remove(); } });
    await until(() => t.results.length > 0, 3000);
    ok(enable === 1 && calls === 1 && t.results[0].status === "dry-run", "(c) control: the Enable APIs dialog is cleared as before and the handler runs", JSON.stringify(t.results[0]));
    t.stop();
  }

  {
    // (d) a job with an Agree click on record is left to its handler (unverified), never failed by a blocker.
    let calls = 0;
    const url = "https://console.cloud.google.com/marketplace/agreements/anthropic/anthropic-867.cloudpartnerservices.goog?project=proj-one";
    const html = '<!doctype html><html><head></head><body><div role="alert">Permission denied</div></body></html>';
    const t = boot({ html, url, job: { agreeClicked: true, phase: "agreements" }, current: { jobIndex: 0, phase: "agreements" },
      agreementsHandler: async () => { calls += 1; return { status: "unverified", message: "Agree was already clicked for this job; no confirmation observed; check manually" }; } });
    await until(() => t.results.length > 0, 2000);
    ok(calls === 1 && t.results[0].status === "unverified", "(d) a permission error with Agree on record: the handler reports unverified, the blocker does not turn it into failed", JSON.stringify(t.results[0]));
    t.stop();
  }

  {
    // (e) the recorded "Enable APIs" dialog dump plus a permission banner: the page loop reports the blocker before the
    // dialog step, so neither the dialog's Enable nor the model page's Enable is clicked.
    const snapB = E.readSnapshot(E.findRun("B") || "", "01-model-page-api-dialog");
    if (!snapB) skip("(e) the page loop on the Enable APIs dump with a permission banner", "recon dump not present");
    else {
      const project = new URL(snapB.url).searchParams.get("project");
      const slug = (new URL(snapB.url).pathname.split("/").pop());
      const html = snapB.html.replace("</body>", '<div role="alert">You do not have permission to enable services in this project.</div></body>');
      let handlerCalls = 0;
      const t = boot({ html, url: snapB.url, forms: snapB.forms, job: { projectId: project, modelSlug: slug }, handler: async () => { handlerCalls += 1; return null; } });
      let clicks = 0;
      for (const b of t.env.D.qa("button")) b.addEventListener("click", () => { clicks += 1; });
      await until(() => t.results.length > 0, 4000);
      ok(clicks === 0 && handlerCalls === 0 && t.results[0] && t.results[0].status === "failed" && t.results[0].message === "missing permission: You do not have permission to enable services in this project.",
        "(e) the recorded Enable APIs dialog with a permission banner: failed as missing permission, no button clicked (the dialog's Enable included), no handler run", `${JSON.stringify(t.results[0])} clicks=${clicks}`);
      t.stop();
    }
  }

  console.log("--- (0.8.0) Agree on record: the job ends unverified, never failed, and no handler runs off the Agreements page");
  {
    // (f) Agree on record, then the model page with a permission alert.
    let calls = 0;
    const html = MODEL_HTML.replace("</body>", '<div role="alert">Permission denied: you cannot enable this model.</div></body>');
    const t = boot({ html, job: { agreeClicked: true, phase: "agreements" }, current: { jobIndex: 0, phase: "agreements" }, handler: async () => { calls += 1; return null; } });
    let clicks = 0; for (const b of t.env.D.qa("button")) b.addEventListener("click", () => { clicks += 1; });
    await until(() => t.results.length > 0, 2000);
    ok(calls === 0 && clicks === 0 && t.results[0] && t.results[0].status === "unverified" && /^Agree was clicked but the tab now shows the model page; no confirmation observed; check manually$/.test(t.results[0].message),
      "(f) Agree on record, then the model page with a permission alert: unverified, no handler, nothing clicked", JSON.stringify(t.results[0]));
    t.stop();
  }
  {
    // (g) Agree on record, then the recorded Fable 5.1 model page.
    const fableSnap = E.readSnapshot(E.findRun("E") || "", "01-model-page");
    if (!fableSnap) skip("(g) Agree on record on the recorded Fable page", "recon dump not present");
    else {
      const project = new URL(fableSnap.url).searchParams.get("project");
      let calls = 0;
      const t = boot({ html: fableSnap.html, url: fableSnap.url, forms: fableSnap.forms, job: { projectId: project, modelSlug: "claude-fable-5-1", agreeClicked: true, phase: "agreements" }, current: { jobIndex: 0, phase: "agreements" }, handler: async () => { calls += 1; return null; } });
      const addendum = t.env.D.q('.addendum-banner-container input[type="checkbox"]');
      await until(() => t.results.length > 0, 4000);
      ok(calls === 0 && !addendum.checked && t.results[0] && t.results[0].status === "unverified" && /^Agree was clicked but the tab now shows the model page/.test(t.results[0].message),
        "(g) Agree on record, then the recorded Fable page: unverified, no handler, the addendum box untouched", JSON.stringify(t.results[0]));
      t.stop();
    }
  }
  {
    // (h) a handler that records the Agree click and then throws a fatal error: unverified, not failed.
    const t = boot({ html: MODEL_HTML, url: "https://console.cloud.google.com/marketplace/agreements/anthropic/anthropic-867.cloudpartnerservices.goog?project=proj-one",
      agreementsHandler: async (ctx) => { await ctx.updateJob({ agreeClicked: true }); throw new t.env.D.FatalError("refused to click: missing permission: x"); } });
    await until(() => t.results.length > 0, 2000);
    ok(t.results[0] && t.results[0].status === "unverified" && t.results[0].message === "Agree was clicked but refused to click: missing permission: x; no confirmation observed; check manually",
      "(h) a fatal error after the Agree record: reported unverified, never failed", JSON.stringify(t.results[0]));
    t.stop();
  }

  {
    // (i) only purchaseObserved on record (no Agree click): the message does not say "Agree was clicked".
    let calls = 0;
    const t = boot({ job: { purchaseObserved: true, phase: "agreements" }, current: { jobIndex: 0, phase: "agreements" }, handler: async () => { calls += 1; return null; } });
    await until(() => t.results.length > 0, 2000);
    ok(calls === 0 && t.results[0] && t.results[0].status === "unverified" && t.results[0].message === "the console reported a purchase but the tab now shows the model page; no confirmation observed; check manually",
      "(i) purchaseObserved only, then the model page: unverified, worded as an observed purchase (not \"Agree was clicked\")", JSON.stringify(t.results[0]));
    t.stop();
  }

  console.log("--- (T5) check only: the pre-action step never clears the \"Enable APIs\" dialog; the loop reports not-enabled and clicks nothing");
  {
    // run.checkOnly with the dialog on the model page: not-enabled at once, no button pressed, the real model handler never clicks.
    const t = boot({ html: MODEL_HTML.replace("</body>", API_DIALOG + "</body>"), run: { runId: "r1", live: false, checkOnly: true } });
    let pressed = 0;
    for (const b of t.env.D.qa("button")) b.addEventListener("click", () => { pressed += 1; });
    await until(() => t.results.length > 0, 3000);
    await sleep(150);
    const r = t.results[0];
    ok(r && r.status === "not-enabled" && r.message === 'not enabled: the console asks to enable the Agent Platform API first ("Enable APIs" dialog); nothing was clicked (check only)' && t.results.length === 1 && pressed === 0,
      "(T5) run.checkOnly and the dialog in the page: not-enabled naming the dialog, no button clicked (the dialog's Enable and the model Enable included)", `${JSON.stringify(t.results)} pressed=${pressed}`);
    ok(!t.logs.some((m) => /"Enable APIs" dialog: clicked Enable/.test(m)), "(T5) no dialog clearing was logged", t.logs.join(" | "));
    t.stop();
  }
  {
    // (T5 control) the same page without checkOnly: the dialog's Enable is clicked (the pre-action step clears it) and the handler runs.
    let calls = 0, enable = 0;
    const t = boot({ html: MODEL_HTML.replace("</body>", API_DIALOG + "</body>"), handler: async () => { calls += 1; return { status: "dry-run", message: "x" }; } });
    for (const b of t.env.D.qa("mat-dialog-container button")) b.addEventListener("click", () => { if (t.env.D.text(b) === "Enable") { enable += 1; t.env.D.q(".cdk-overlay-container").remove(); } });
    await until(() => t.results.length > 0, 3000);
    ok(enable === 1 && calls === 1 && t.results[0].status === "dry-run", "(T5 control) without checkOnly the dialog's Enable is clicked and the handler runs", JSON.stringify(t.results[0]));
    t.stop();
  }

  console.log("--- (api policy) the pre-action step reports the status the dialog step returns");
  {
    // The real dialog step under the policy "ask": Skip on the panel -> the loop reports skipped-by-you, nothing clicked, the handler never runs.
    let calls = 0, pressed = 0;
    const t = boot({ html: MODEL_HTML.replace("</body>", API_DIALOG + "</body>"), settings: { api_enable_policy: "ask" }, handler: async () => { calls += 1; return { status: "dry-run", message: "x" }; } });
    for (const b of t.env.D.qa("mat-dialog-container button")) b.addEventListener("click", () => { pressed += 1; });
    await until(() => !!t.env.document.querySelector('#mgc-panel button[data-action="skip"]'), 3000);
    const skipBtn = t.env.document.querySelector('#mgc-panel button[data-action="skip"]');
    if (skipBtn) skipBtn.click();
    await until(() => t.results.length > 0, 3000);
    const r = t.results[0];
    ok(r && r.status === "skipped-by-you" && r.message === 'skipped by you at the "Enable APIs" dialog for proj-one: nothing was clicked' && pressed === 0 && calls === 0,
      "(api policy) Skip at the ask panel in the pre-action step: the loop reports skipped-by-you (status passthrough), no click, no handler", `${JSON.stringify(r)} pressed=${pressed} calls=${calls}`);
    ok(t.phases.includes("awaiting_confirmation(api-enable)"), "(api policy) the loop's ask wait set awaiting_confirmation(api-enable)", t.phases.join());
    t.stop();
  }
  {
    // control: the policy never -> the loop still reports failed with the dialog step's message.
    let calls = 0, pressed = 0;
    const t = boot({ html: MODEL_HTML.replace("</body>", API_DIALOG + "</body>"), settings: { api_enable_policy: "never" }, handler: async () => { calls += 1; return { status: "dry-run", message: "x" }; } });
    for (const b of t.env.D.qa("mat-dialog-container button")) b.addEventListener("click", () => { pressed += 1; });
    await until(() => t.results.length > 0, 3000);
    const r = t.results[0];
    ok(r && r.status === "failed" && /^API enablement required outside the extension: the console asks to enable The Agent Platform API must be enabled to use this page\. in proj-one/.test(r.message) && pressed === 0 && calls === 0,
      "(api policy) control: a failed object from the dialog step still reports failed with its message, no click", `${JSON.stringify(r)} pressed=${pressed}`);
    t.stop();
  }
  {
    // check only, a model page with an offered Enable and no dialog: the real handler reports not-enabled, no click; the badge says CHECK ONLY.
    const t = boot({ run: { runId: "r1", live: false, checkOnly: true } });
    let clicks = 0; t.env.S.model.enableButton().addEventListener("click", () => { clicks += 1; });
    let badgeSeen = "";
    await until(() => { const b = t.badge() || ""; if (/then: /.test(b)) badgeSeen = badgeSeen || b; return t.results.length > 0; }, 3000);
    const r = t.results[0];
    ok(r && r.status === "not-enabled" && r.message === "not enabled: the Enable button is offered; nothing was clicked (check only)" && clicks === 0, "check only, an offered Enable through the loop: not-enabled, Enable never clicked", `${JSON.stringify(r)} clicks=${clicks}`);
    await until(() => /finished/.test(t.badge() || ""), 1000);
    ok(/^MG Clicker \[DRY RUN · CHECK ONLY\] job 1\/1/.test(t.badge() || ""), "the badge header reads [DRY RUN · CHECK ONLY]", t.badge());
    ok(/then: read the enabled state, click nothing \(check only\)/.test(badgeSeen), "the model page's plan reads \"read the enabled state, click nothing (check only)\"", badgeSeen);
    t.stop();
    // control: a run without checkOnly reads [DRY RUN] and the usual plan.
    const c = boot({ handler: async () => { await sleep(100); return { status: "dry-run", message: "x" }; } });
    let seenC = "";
    await until(() => { const b = c.badge() || ""; if (/then: /.test(b)) seenC = seenC || b; return c.results.length > 0; }, 3000);
    ok(/^MG Clicker \[DRY RUN\] job 1\/1/.test(seenC) && /then: stop before Enable \(dry run\)/.test(seenC), "control: without checkOnly the badge reads [DRY RUN] and the plan stops before Enable", seenC);
    c.stop();
  }

  console.log("--- (0.8.0) the badge shows PAUSED while the run is paused between jobs");
  {
    const t = boot({ handler: async () => ({ status: "dry-run", message: "ok" }), moreJobs: [{ projectId: "proj-one", modelSlug: "claude-sonnet-4-6", status: "pending" }] });
    await until(() => t.results.length > 0, 2000);
    t.state.paused = true;
    t.fire({ paused: { newValue: true } });
    await until(() => /PAUSED/.test(t.badge() || ""), 1500);
    ok(/MG Clicker \[DRY RUN\] PAUSED job 1\/2/.test(t.badge() || "") && /PAUSED: Resume in the popup starts the next job/.test(t.badge() || ""), "paused after job 1: the badge's first line and step line say PAUSED", t.badge());
    t.state.paused = false;
    t.fire({ paused: { newValue: false } });
    await until(() => !/PAUSED/.test(t.badge() || ""), 1500);
    ok(!/PAUSED/.test(t.badge() || "") && /finished, waiting for next job/.test(t.badge() || ""), "resumed: PAUSED is gone from the badge", t.badge());
    t.stop();
  }

  console.log("--- the badge's line 1 carries the run's percent, elapsed time and estimate; the summary title the total time");
  {
    const now = Date.now();
    const J = (projectId, status, startedAt, finishedAt, extra) => Object.assign({ projectId, modelSlug: "claude-haiku-4-5", status, phase: null, startedAt: startedAt || null, finishedAt: finishedAt || null, productId: null, agreeClicked: false }, extra);
    // Job 1 navigated in 30 s, job 2 left out by the guard (finished, not in the mean), job 3 running, job 4 pending: 2/4, 50 %, ~01:00 left (2 jobs left x 30 s).
    let t = boot({ handler: async () => null, run: { runId: "r1", live: false, startedAt: now - 192000 }, current: { jobIndex: 2, phase: "navigate" },
      queue: [J("proj-a", "dry-run", now - 192000, now - 162000), J("proj-b", "skipped", now - 162000, now - 162000, { leftOut: "done" }), J("proj-one", "running", now - 5000), J("proj-d", "pending")] });
    await until(() => / % · /.test(t.badge() || ""), 2000);
    let line1 = (t.badge() || "").split("\n")[0];
    ok(/^MG Clicker \[DRY RUN\] job 3\/4 · proj-one · claude-haiku-4-5 · 00:0\d · 50 % · 03:1\d · ~01:00 left$/.test(line1), "line 1: the job counter, then the percent, the run's elapsed time and ~mm:ss left (the mean of the navigated jobs x the jobs left)", line1);
    ok(/MG Clicker \[DRY RUN\] job 3\/4 · proj-one · claude-haiku-4-5 · 00:0\d/.test(t.badge() || "") && /step: /.test(t.badge() || "") && /then: stop before Enable \(dry run\) · next job: proj-d · claude-haiku-4-5/.test(t.badge() || ""), "control: the existing badge texts (job counter, step line, plan and next job) are unchanged", t.badge());
    t.state.paused = true;
    t.fire({ paused: { newValue: true } });
    await until(() => /· paused$/m.test(t.badge() || ""), 1500);
    line1 = (t.badge() || "").split("\n")[0];
    ok(/^MG Clicker \[DRY RUN\] PAUSED job 3\/4 · .* · 50 % · 03:1\d · paused$/.test(line1), "paused: \"paused\" in place of the estimate", line1);
    t.stop();
    // Nothing navigated has finished yet: estimating….
    t = boot({ handler: async () => null, run: { runId: "r1", live: false, startedAt: now - 7000 }, job: { startedAt: now - 7000 }, moreJobs: [J("proj-two", "pending")] });
    await until(() => / % · /.test(t.badge() || ""), 2000);
    line1 = (t.badge() || "").split("\n")[0];
    ok(/^MG Clicker \[DRY RUN\] job 1\/2 · proj-one · claude-haiku-4-5 · 00:0\d · 0 % · 00:0\d · estimating…$/.test(line1), "no navigated job finished yet: \"estimating…\"", line1);
    t.stop();
    // The end-of-run summary: the title carries the total time.
    t = boot({ running: false, current: null, queue: [J("proj-a", "dry-run", now - 760000, now - 400000), J("proj-b", "dry-run", now - 400000, now - 10000)], run: { runId: "r1", live: false, startedAt: now - 770000, finishedAt: now - 10000, reason: "all jobs processed" }, summary: { runId: "r1", tabId: 100, reason: "all jobs processed", ack: false }, handler: async () => null });
    await until(() => t.summary() !== null, 2000);
    ok(/^MG Clicker: run all jobs processed · 2 job\(s\) in 12:40\ndone 0 · dry-run 2 · /.test(t.badge() || ""), "the summary title ends with \" in 12:40\" (finishedAt - startedAt), the counts under it", t.badge());
    t.stop();
  }

  console.log("--- (M6) the console-link deep link (#mgc= on a console page) was dropped in 0.9.0: such a URL sends nothing and is left alone");
  {
    // The same page with and without the old fragment: the messages sent
    // must be the same (an idle tab's own traffic only), none may carry the
    // fragment, and the URL and the history state must stay as they were.
    const HASH = "#mgc=v1;projects=p-one-1;models=latest";
    const runIt = async (url) => {
      const replaced = [];
      const spy = (env) => {
        const h = env.win.history;
        const realReplace = h.replaceState.bind(h), realPush = h.pushState.bind(h);
        h.replaceState = (...args) => { replaced.push(args); return realReplace(...args); };
        h.pushState = (...args) => { replaced.push(args); return realPush(...args); };
      };
      const t = boot({ running: false, current: null, url, beforeLoad: spy });
      await sleep(400); // longer than the default 250 ms URL poll the dropped watcher used
      t.fire({ running: { newValue: false } }); await sleep(60);
      return { t, replaced };
    };
    const plain = await runIt("https://console.cloud.google.com/x?project=p-one-1");
    const withLink = await runIt("https://console.cloud.google.com/x?project=p-one-1" + HASH);
    ok(JSON.stringify(withLink.t.sent.map((m) => m.type)) === JSON.stringify(plain.t.sent.map((m) => m.type)), "(M6) a console page with #mgc= sends exactly the messages the same page sends without it", JSON.stringify([plain.t.sent.map((m) => m.type), withLink.t.sent.map((m) => m.type)]));
    ok(!withLink.t.sent.some((m) => /mgc=|deep-link/.test(JSON.stringify(m))), "(M6) no message carries the fragment or a deep-link type", JSON.stringify(withLink.t.sent));
    ok(withLink.t.env.win.location.href === "https://console.cloud.google.com/x?project=p-one-1" + HASH && withLink.t.env.win.location.hash === HASH, "(M6) the URL is not touched: the fragment stays where it was", withLink.t.env.win.location.href);
    ok(withLink.replaced.length === 0, "(M6) no history.replaceState or pushState call", JSON.stringify(withLink.replaced));
    ok(withLink.t.results.length === 0 && withLink.t.phases.length === 0 && withLink.t.updates.length === 0 && !withLink.t.badgeVisible(), "(M6) control: no job message, no phase, no badge");
    plain.t.stop(); withLink.t.stop();
    const src = fs.readFileSync(path.join(E.EXT, "content/main.js"), "utf8");
    ok(!/mgc=|location\.hash|readDeepLink|keepLinkFragmentOut|DEEP_LINK/.test(src), "(M6) main.js holds no fragment reader, no watcher and no deep-link message");
    const manifest = JSON.parse(fs.readFileSync(path.join(E.EXT, "manifest.json"), "utf8"));
    const cs = manifest.content_scripts[0];
    ok(JSON.stringify(cs.matches) === JSON.stringify(["https://console.cloud.google.com/*"]) && cs.all_frames !== true && cs.js[cs.js.length - 1] === "content/main.js", "(M6 control) the manifest injects the content script on the console origin only, top frame only, main.js last");
  }

  E.finish("main loop");
  process.exit(0);
})();
