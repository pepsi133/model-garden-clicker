/*
 * 0.10.0: models that are enabled by the Enable click alone (no
 * questionnaire). docs/scoping/05-enable-without-form.md, "Test plan,
 * layer 1". The fixtures are hand-made from Phase 0 run 1's structure, so
 * nothing here skips: a model page with vertex-ai-request-access-button
 * and no call-to-action stack; after the click a script shows the
 * "Enabling model" snackbar, then swaps in the Studio wrapper ("Open in
 * studio") and the success snackbar.
 *
 * Cases (numbers as in the plan):
 *   1  plain flow: the click opens the questionnaire route; enableClicked
 *      recorded, enableCommitted not;
 *   2  no-form, full run: one guarded click; done; enableCommitted;
 *   3  the success snackbar before (or without) the swap: done;
 *   4  the enabled state for less than the hold: no done;
 *   5  nothing until enable_confirm_ms: unverified, no retry, one click;
 *   6  a non-timeout error inside the wait: unverified;
 *   7  dry run: no click; dry-run (D1 option 1: there is no box);
 *   9  re-entry with enableClicked on record: no click; done or unverified,
 *      never skipped;
 *  10  re-entry in the same document (the "Enable APIs" dialog cleared the
 *      loop's memory): no second click;
 *  11  guard refusals, one each;
 *  12  step-by-step: no click without a trusted Continue; the user's own
 *      Enable click is judged and the extension does not click;
 *  13  consent precedence: an addendum checkbox fails the job before any click;
 *  14  isAlreadyEnabled() text fallback;
 * and the console's refusal after Enable, a blocker after Enable, and the
 * "Enable APIs" dialog after Enable.
 */
"use strict";
const E = require("./lib/env.cjs");
const { ok, trustedClick } = E;
const { liveCtx } = require("./lib/live-ctx.cjs");

const MODEL_URL = "https://console.cloud.google.com/agent-platform/publishers/anthropic/model-garden/claude-haiku-4-5?project=proj-one";
const QUESTIONNAIRE_URL = "https://console.cloud.google.com/agent-platform/model-garden/questionnaire?project=proj-one&model=publishers/anthropic/models/claude-haiku-4-5&mp=anthropic/anthropic-123.cloudpartnerservices.goog";
// Run 1's page before the click: the request-access wrapper, no stack.
const RUN1_PAGE = '<!doctype html><html><head></head><body><div role="main"><h1>Claude Haiku 4.5</h1>' +
  '<vertex-ai-request-access-button id="wrap"><button> Enable </button></vertex-ai-request-access-button></div>' +
  '<div class="cdk-overlay-container" id="overlay"></div></body></html>';
const STUDIO = '<vai-model-garden-call-to-action-button-stack><div><vertex-ai-open-generation-ai-studio-button><a> Open in studio </a></vertex-ai-open-generation-ai-studio-button></div></vai-model-garden-call-to-action-button-stack>';
const SNACK = (text) => `<mat-snack-bar-container><simple-snack-bar><div class="mat-mdc-snack-bar-label">${text}</div></simple-snack-bar></mat-snack-bar-container>`;
const REFUSAL = '<mat-dialog-container role="dialog"><behavior-failure-dialog><h1 matdialogtitle>Action Required: Choose Different Billing Account</h1><div>This product cannot be purchased using a billing account currently associated with a free trial.</div></behavior-failure-dialog></mat-dialog-container>';
const API_DIALOG = '<mat-dialog-container role="dialog" id="api"><apis-enabler><h1 matdialogtitle> Enable APIs </h1><div matdialogactions><button> Cancel </button><button> Enable </button></div></apis-enabler></mat-dialog-container>';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let replacedEnv = null; // the latest env from envFor(): the node-replace case changes its page from inside onRefresh

function envFor(opts) {
  const o = opts || {};
  const env = E.makeEnv({ html: o.html || RUN1_PAGE, url: o.url || MODEL_URL });
  env.K.URL_POLL_MS = 20;
  env.K.TIMEOUTS.MODEL_READY = 1000;
  env.K.TIMEOUTS.ENABLE_CONFIRM = o.confirm || 1500;
  env.K.ENABLE_SNACKBAR_GRACE_MS = o.grace || 300;
  replacedEnv = env;
  return env;
}

/** Count clicks on the model page's Enable and run `onClick` (the console's behavior) after each. */
function armEnable(env, onClick) {
  const state = { n: 0 };
  const btn = env.S.model.enableButton();
  btn.addEventListener("click", () => { state.n += 1; if (onClick) onClick(); });
  return state;
}

/** Run 1's no-form behavior: progress snackbar, then the wrapper swap and the success snackbar. */
function noForm(env, o) {
  const t = o || {};
  const body = env.document.body;
  return () => {
    setTimeout(() => body.insertAdjacentHTML("beforeend", `<div id="progress">${SNACK("Enabling model, it may take a few seconds.")}</div>`), t.progressAt || 30);
    setTimeout(() => { const p = env.document.getElementById("progress"); if (p) p.remove(); }, (t.swapAt || 120) - 10);
    if (t.swapAt !== null) setTimeout(() => {
      const wrap = env.document.getElementById("wrap");
      if (wrap) wrap.remove();
      env.document.querySelector('[role="main"]').insertAdjacentHTML("beforeend", STUDIO);
    }, t.swapAt || 120);
    if (t.snackAt !== null) setTimeout(() => body.insertAdjacentHTML("beforeend", SNACK("The model is enabled successfully.")), t.snackAt || 130);
  };
}

(async () => {
  console.log("--- 1. plain flow: the click opens the questionnaire route");
  {
    const env = envFor();
    const clicks = armEnable(env, () => setTimeout(() => env.dom.reconfigure({ url: QUESTIONNAIRE_URL }), 50));
    const ctx = liveCtx(env);
    const result = await env.A.handleModelPage(ctx);
    ok(result === null && clicks.n === 1, "the flow continues (null) after one click", JSON.stringify(result));
    ok(ctx.state.queue[0].enableClicked === true && ctx.state.queue[0].enableCommitted !== true, "enableClicked recorded, enableCommitted not", JSON.stringify(ctx.state.queue[0]));
    ok(ctx.phases.join() === "model,model_enable,questionnaire", "phases: model, model_enable for the guarded click and its wait, then questionnaire at once on the route change (1.1.0: an \"Enable APIs\" dialog that stays open is no longer judged as a pending Enable)", ctx.phases.join());
    ok(ctx.state.current.phase === "questionnaire", "the current phase is questionnaire when the handler returns");
    ok(env.K.enablePending(ctx.state.queue[0], ctx.state.current) === false, "the click is not pending once the route reached the questionnaire");
    ok(ctx.marks.includes("left the model page"), "the route change is marked", ctx.marks.join(" | "));
    env.win.close();
  }

  console.log("--- 2. no-form, full run: done");
  {
    const env = envFor();
    const clicks = armEnable(env, noForm(env, { snackAt: null }));
    const ctx = liveCtx(env);
    const t0 = Date.now();
    const result = await env.A.handleModelPage(ctx);
    ok(clicks.n === 1 && result && result.status === "done" && result.message === "enabled: Enable clicked and the enabled state seen on the model page (no questionnaire)", "one guarded click; done with the D2 message", JSON.stringify(result));
    ok(Date.now() - t0 >= env.K.enabledConfirmMs(), "the enabled state was held for enabledConfirmMs() before done");
    ok(ctx.state.queue[0].enableClicked === true && ctx.state.queue[0].enableCommitted === true, "enableClicked and enableCommitted on record", JSON.stringify(ctx.state.queue[0]));
    ok(ctx.updates[0].enableClicked === true && ctx.updates.findIndex((u) => u.enableCommitted) > 0, "the click was recorded before the commit", JSON.stringify(ctx.updates));
    ok(ctx.logs.some((l) => /Enabling model, it may take a few seconds\..*the click was accepted/.test(l)), "the progress snackbar is logged (not success)", ctx.logs.join(" | "));
    ok(ctx.logs.some((l) => /^LIVE: clicking Enable/.test(l)), "the guard logged its LIVE click");
    env.win.close();
  }

  console.log("--- 3. the success snackbar: done, with or without the swap");
  {
    const env = envFor({ grace: 200 });
    const clicks = armEnable(env, noForm(env, { swapAt: null, snackAt: 60 }));
    const ctx = liveCtx(env);
    const t0 = Date.now();
    const result = await env.A.handleModelPage(ctx);
    const ms = Date.now() - t0;
    ok(clicks.n === 1 && result && result.status === "done" && /^enabled: Enable clicked and the console reported "The model is enabled successfully\." \(no questionnaire\)$/.test(result.message) && ms >= 250 && ms < 1400, `snackbar, no swap: done after the snackbar grace (${ms} ms), before enable_confirm_ms`, JSON.stringify(result));
    ok(ctx.state.queue[0].enableCommitted === true, "enableCommitted recorded");
    env.win.close();
  }
  {
    const env = envFor({ grace: 5000 });
    armEnable(env, noForm(env, { snackAt: 40, swapAt: 120 }));
    const ctx = liveCtx(env);
    const t0 = Date.now();
    const result = await env.A.handleModelPage(ctx);
    ok(result && result.status === "done" && /enabled state seen/.test(result.message) && Date.now() - t0 < 1400, "snackbar first, swap 80 ms later: done on the held enabled state, inside the grace", JSON.stringify(result));
    env.win.close();
  }
  {
    // The snackbar arrives, the grace runs past enable_confirm_ms: still done (the snackbar is authoritative).
    const env = envFor({ confirm: 400, grace: 1000 });
    armEnable(env, noForm(env, { swapAt: null, snackAt: 100 }));
    const result = await env.A.handleModelPage(liveCtx(env));
    ok(result && result.status === "done" && /The model is enabled successfully/.test(result.message), "snackbar seen, then enable_confirm_ms ends inside the grace: done", JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 4. the enabled state for less than the hold: no done");
  {
    const env = envFor({ confirm: 1200 });
    armEnable(env, () => {
      setTimeout(() => { env.document.querySelector('[role="main"]').insertAdjacentHTML("beforeend", STUDIO); env.document.getElementById("wrap").style.display = "none"; }, 50);
      // isAlreadyEnabled() reads the wrapper's presence: remove it for 200 ms, then put it back.
      setTimeout(() => { env.document.getElementById("wrap").remove(); }, 60);
      setTimeout(() => { env.document.querySelector('[role="main"]').insertAdjacentHTML("beforeend", '<vertex-ai-request-access-button id="wrap"><button> Enable </button></vertex-ai-request-access-button>'); }, 260);
    });
    const ctx = liveCtx(env);
    const result = await env.A.handleModelPage(ctx);
    ok(result && result.status === "unverified" && /neither the questionnaire nor the enabled state appeared within 1 s/.test(result.message), "the enabled state for 200 ms (< 500 ms hold) is not done; the wait ends unverified", JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 5. nothing until enable_confirm_ms: unverified, never failed, one click");
  {
    const env = envFor({ confirm: 300 });
    const clicks = armEnable(env);
    const ctx = liveCtx(env);
    let err = null, result = null;
    try { result = await env.A.handleModelPage(ctx); } catch (e) { err = e; }
    ok(!err && result && result.status === "unverified" && /^Enable clicked but neither the questionnaire nor the enabled state appeared within 0 s; in some projects the Enable click enables the model at once; check manually$/.test(result.message), "unverified with the D2 message, no error thrown (the loop cannot retry)", err ? err.message : JSON.stringify(result));
    ok(clicks.n === 1 && ctx.state.queue[0].enableCommitted === true, "one click; enableCommitted recorded at the timeout", JSON.stringify(ctx.state.queue[0]));
    // The loop's second attempt on the same page (it never comes after a result, but if it did): no second click.
    const again = await env.A.handleModelPage(ctx);
    ok(clicks.n === 1 && again && again.status === "unverified" && /^Enable was already clicked for this job but the model page shows the Enable button again/.test(again.message), "a second pass: the re-entry rule, no second click", JSON.stringify(again));
    env.win.close();
  }

  console.log("--- 6. a non-timeout error inside the wait: unverified, no retry");
  {
    const env = envFor();
    const clicks = armEnable(env, () => { env.S.model.isAlreadyEnabled = () => { throw new Error("selector exploded"); }; });
    const ctx = liveCtx(env);
    let err = null, result = null;
    try { result = await env.A.handleModelPage(ctx); } catch (e) { err = e; }
    ok(!err && clicks.n === 1 && result && result.status === "unverified" && /an error ended the wait for its outcome \(selector exploded\)/.test(result.message) && ctx.state.queue[0].enableCommitted === true, "unverified naming the error; enableCommitted recorded", err ? err.message : JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 7. dry run: no click, dry-run");
  {
    for (const [label, opts] of [["dry run (live_mode off)", { live: false }], ["live_mode on now but the run started dry", { live: false, settings: { live_mode: true } }]]) {
      const env = envFor();
      const clicks = armEnable(env, noForm(env));
      const ctx = liveCtx(env, opts);
      const result = await env.A.handleModelPage(ctx);
      ok(clicks.n === 0 && result && result.status === "dry-run" && /^dry run: stopped before Enable; in some projects the Enable click enables the model/.test(result.message), `${label}: no click; dry-run`, JSON.stringify(result));
      ok(ctx.updates.length === 0 && !ctx.phases.includes("model_enable"), `${label}: nothing recorded, no model_enable phase`, JSON.stringify(ctx.updates));
      env.win.close();
    }
    const env = envFor({ html: RUN1_PAGE.replace('<vertex-ai-request-access-button id="wrap"><button> Enable </button></vertex-ai-request-access-button>', STUDIO) });
    const result = await env.A.handleModelPage(liveCtx(env, { live: false }));
    ok(result && result.status === "skipped", "dry run on an enabled model: skipped, as before", JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 9. re-entry with enableClicked on record (a new document): no click, never skipped");
  {
    const enabledPage = RUN1_PAGE.replace('<vertex-ai-request-access-button id="wrap"><button> Enable </button></vertex-ai-request-access-button>', STUDIO);
    let env = envFor({ html: enabledPage });
    let ctx = liveCtx(env, { job: { enableClicked: true } });
    let result = await env.A.handleModelPage(ctx);
    ok(ctx.phases[0] === "model_enable" && !ctx.phases.includes("model"), "re-entry: judged in phase model_enable from the start (1.1.0: a Stop during the judgement counts the click as pending)", ctx.phases.join());
    ok(result && result.status === "done" && /^enabled: Enable was clicked earlier for this job and the enabled state is now seen/.test(result.message) && ctx.state.queue[0].enableCommitted === true, "enabled page: done (not skipped), enableCommitted recorded", JSON.stringify(result));
    env.win.close();
    env = envFor();
    const clicks = armEnable(env);
    ctx = liveCtx(env, { job: { enableClicked: true } });
    let pendingSeen = null;
    const realSet = ctx.setPhase;
    ctx.setPhase = async (p, a) => { const r = await realSet(p, a); if (pendingSeen === null) pendingSeen = env.K.enablePending(ctx.state.queue[0], ctx.state.current); return r; };
    result = await env.A.handleModelPage(ctx);
    ok(pendingSeen === true, "re-entry: while it is judged, K.enablePending is true (a Stop now would end it unverified)", String(pendingSeen));
    ok(clicks.n === 0 && result && result.status === "unverified" && /^Enable was already clicked for this job but the model page shows the Enable button again; the click may have enabled the model; check manually$/.test(result.message), "Enable visible: unverified, no click", JSON.stringify(result));
    env.win.close();
    env = envFor({ html: '<!doctype html><html><body><div role="main"></div></body></html>' });
    env.K.TIMEOUTS.MODEL_READY = 200;
    ctx = liveCtx(env, { job: { enableClicked: true } });
    result = await env.A.handleModelPage(ctx);
    ok(result && result.status === "unverified" && /neither the enabled state nor the Enable button showed within 0 s/.test(result.message), "nothing rendered: unverified (no retry, no timeout error)", JSON.stringify(result));
    env.win.close();
    // A dry run with the record (a run started in 0.9.0 cannot have it, but a reload can): the same judgment, no click.
    env = envFor({ html: enabledPage });
    result = await env.A.handleModelPage(liveCtx(env, { live: false, job: { enableClicked: true } }));
    ok(result && result.status === "done", "the re-entry rule comes before the dry-run stop", JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 10. re-entry in the same document after the record failed to persist: no second click");
  {
    const env = envFor({ confirm: 200 });
    const clicks = armEnable(env);
    // The worker accepts the click record, then storage loses it (a stale read): the content script's memory still blocks.
    const ctx = liveCtx(env);
    await env.A.handleModelPage(ctx);
    ctx.state.queue[0].enableClicked = false;
    ctx.state.queue[0].enableCommitted = false;
    const second = await env.A.handleModelPage(ctx);
    ok(clicks.n === 1 && second && second.status === "unverified" && /already clicked/.test(second.message), "the handler runs again (handled keys cleared): judged, never clicked a second time", JSON.stringify(second));
    let err = null;
    ctx.state.current.phase = "model_enable";
    try { await env.A.clickEnableGuarded(ctx); } catch (e) { err = e; }
    ok(err && err.name === "ForbiddenClickError" && /Enable was already clicked for this job in this tab/.test(err.message) && clicks.n === 1, "the guard itself refuses a second click in this document", err && err.message);
    env.win.close();
  }

  console.log("--- 11. guard refusals: no click in each case");
  const guardCase = async (label, setup, expect, opts) => {
    const env = envFor();
    const clicks = armEnable(env);
    const ctx = liveCtx(env, opts);
    ctx.state.current.phase = "model_enable";
    if (setup) setup(env, ctx);
    let err = null;
    try { await env.A.clickEnableGuarded(ctx); } catch (e) { err = e; }
    ok(err && expect.test(err.message) && clicks.n === 0, `${label}: refused, no click`, err ? `${err.name}: ${err.message}` : "no error");
    env.win.close();
    return { err, ctx };
  };
  await guardCase("dry run", null, /the run was started in dry-run mode: a dry run never clicks the model page's Enable/, { live: false });
  await guardCase("live_mode switched off after Start", (env, ctx) => { ctx.state.settings.live_mode = false; }, /refused to click: live_mode is not true$/);
  await guardCase("another project in the URL", (env, ctx) => { ctx.state.queue[0].projectId = "proj-two"; }, /page project "proj-one" is not the job's project "proj-two"/);
  await guardCase("another model in the URL", (env, ctx) => { ctx.state.queue[0].modelSlug = "claude-opus-4-6"; }, /page model "claude-haiku-4-5" is not the job's model "claude-opus-4-6"/);
  await guardCase("phase not model_enable", (env, ctx) => { ctx.state.current.phase = "model"; }, /job phase is "model", not "model_enable"/);
  await guardCase("a dialog open", (env) => { env.document.getElementById("overlay").insertAdjacentHTML("beforeend", REFUSAL); }, /a console dialog is open/);
  await guardCase("a blocker present", (env) => { env.document.body.insertAdjacentHTML("beforeend", '<div role="alert">You do not have permission to enable this model.</div>'); }, /refused to click: missing permission/);
  await guardCase("the button disabled", (env) => { env.S.model.enableButton().setAttribute("aria-disabled", "true"); }, /Enable button is disabled/);
  await guardCase("the button hidden", (env) => { env.document.getElementById("wrap").style.display = "none"; }, /Enable button not visible/);
  await guardCase("no run", (env, ctx) => { ctx.state.running = false; }, /no run is in progress/);
  await guardCase("another job current", (env, ctx) => { ctx.state.current.jobIndex = 1; }, /current job in storage does not match this job/);
  await guardCase("Enable already on record", (env, ctx) => { ctx.state.queue[0].enableClicked = true; }, /Enable was already clicked for this job$/);
  await guardCase("step-by-step on, no Continue", (env, ctx) => { ctx.state.settings.step_by_step = true; }, /no trusted Continue was recorded for this job's Enable step/);
  {
    const replaced = await guardCase("the node replaced between the checks", null, /Enable button changed between the check and the click/, {
      onRefresh: (n, state) => { if (n === 2) { const env = replacedEnv; const wrap = env.document.getElementById("wrap"); wrap.innerHTML = "<button> Enable </button>"; } }
    });
    ok(replaced.err && replaced.err.recordCleared === true && replaced.ctx.state.queue[0].enableClicked === false, "the changed node undid the record", JSON.stringify(replaced.ctx.state.queue[0]));
  }
  {
    const stopped = await guardCase("a Stop during the record round trip", null, /stop/i, { onRefresh: (n, state) => { if (n === 2) state.stopRequested = true; } });
    ok(stopped.err && stopped.err.name === "StoppedError" && stopped.err.recordCleared === true && stopped.ctx.state.queue[0].enableClicked === false, "StoppedError, the record undone", JSON.stringify(stopped.ctx.state.queue[0]));
  }
  {
    const failed = await guardCase("the record not accepted by the worker", null, /could not record the Enable click on the job/, { updateFails: (f) => f.enableClicked === true });
    ok(failed.ctx.state.queue[0].enableClicked !== true, "nothing on record, no click");
  }
  {
    // D.click itself refuses the model page's Enable: only D.enableClick reaches it.
    const env = envFor();
    let err = null;
    try { env.D.click(env.S.model.enableButton()); } catch (e) { err = e; }
    ok(err && err.name === "ForbiddenClickError" && /use clickEnableGuarded\(\)/.test(err.message), "D.click refuses the Enable inside vertex-ai-request-access-button", err && err.message);
    err = null;
    env.document.body.insertAdjacentHTML("beforeend", "<button id='x'> Enable now </button>");
    try { env.D.enableClick(env.document.getElementById("x")); } catch (e) { err = e; }
    ok(err && /not exactly "Enable"/.test(err.message), "D.enableClick refuses a button whose text is not exactly Enable", err && err.message);
    env.win.close();
  }

  console.log("--- 12. step-by-step: a trusted Continue, or the user's own Enable click");
  const contOf = (env) => env.document.querySelector('#mgc-panel button[data-action="continue"]');
  {
    const env = envFor();
    const clicks = armEnable(env, noForm(env, { snackAt: null }));
    const ctx = liveCtx(env, { stepByStep: true });
    const run = env.A.handleModelPage(ctx);
    let done = false; run.then(() => { done = true; });
    await sleep(300);
    ok(!!contOf(env) && clicks.n === 0 && !done, "the panel waits; nothing clicked without a Continue");
    ok(/FULL RUN: Continue clicks Enable\. In some projects this enables claude-haiku-4-5 for proj-one at once, with no questionnaire; the project can be billed for its use\./.test(env.document.getElementById("mgc-panel").textContent), "the panel names the model, the project and the risk", env.document.getElementById("mgc-panel").textContent.slice(0, 300));
    ok(ctx.phases.includes("awaiting_confirmation:enable"), "phase awaiting_confirmation with step enable (the watchdog pauses)", ctx.phases.join());
    contOf(env).click(); // synthetic: ignored
    await sleep(150);
    ok(clicks.n === 0 && ctx.logs.some((l) => /ignored an untrusted Continue click before Enable/.test(l)), "a synthetic Continue click is ignored", ctx.logs.join(" | "));
    trustedClick(contOf(env));
    const result = await run;
    ok(clicks.n === 1 && result && result.status === "done", "a trusted Continue: one guarded click, done", JSON.stringify(result));
    ok(ctx.phases.join() === "model,awaiting_confirmation:enable,model_enable", "phases: model, awaiting_confirmation(enable), model_enable", ctx.phases.join());
    env.win.close();
  }
  {
    const env = envFor();
    const btn = env.S.model.enableButton();
    let clicks = 0;
    btn.addEventListener("click", () => { clicks += 1; noForm(env, { snackAt: null })(); });
    const ctx = liveCtx(env, { stepByStep: true });
    const run = env.A.handleModelPage(ctx);
    await sleep(250);
    trustedClick(btn); // the user's own click on the console's Enable
    const result = await run;
    ok(clicks === 1 && result && result.status === "done" && /^enabled: Enable clicked by you and the enabled state seen/.test(result.message), "the user's own Enable click: judged by the same wait, done; the extension did not click", JSON.stringify(result) + ` clicks=${clicks}`);
    ok(ctx.state.queue[0].enableClicked === true && ctx.state.queue[0].enableClickedByUser === true && ctx.state.queue[0].enableCommitted === true, "enableClicked, enableClickedByUser and enableCommitted on record", JSON.stringify(ctx.state.queue[0]));
    ok(!ctx.logs.some((l) => /LIVE: clicking Enable/.test(l)), "the guard never clicked");
    env.win.close();
  }
  {
    // 1.1.0: Skip on the panel before Enable ends the job skipped-by-you; Enable is never clicked.
    const env = envFor();
    const clicks = armEnable(env, noForm(env, { snackAt: null }));
    const ctx = liveCtx(env, { stepByStep: true });
    const run = env.A.handleModelPage(ctx);
    await sleep(300);
    const skipBtn = env.document.querySelector('#mgc-panel button[data-action="skip"]');
    ok(!!skipBtn && /Skip ends this job without clicking Enable/.test(env.document.getElementById("mgc-panel").textContent), "the Enable panel offers Skip and says what it does", env.document.getElementById("mgc-panel").textContent.slice(0, 400));
    trustedClick(skipBtn);
    const result = await run;
    ok(clicks.n === 0 && result && result.status === "skipped-by-you" && /^skipped by you before Enable/.test(result.message), "Skip before Enable: skipped-by-you, no Enable click", JSON.stringify(result));
    ok(ctx.state.queue[0].enableClicked !== true && ctx.state.queue[0].enableCommitted !== true, "nothing on record: a later run attempts the pair again", JSON.stringify(ctx.state.queue[0]));
    env.win.close();
  }
  {
    // A dry run with step-by-step on: no panel, no click.
    const env = envFor();
    const clicks = armEnable(env);
    const result = await env.A.handleModelPage(liveCtx(env, { live: false, stepByStep: true }));
    ok(clicks.n === 0 && !contOf(env) && result && result.status === "dry-run", "dry run with step-by-step: dry-run before Enable, no panel", JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 13. consent precedence: the addendum fails the job before any click");
  {
    const addendum = '<div class="addendum-banner-container"><mat-checkbox class="mat-mdc-checkbox"><label><input type="checkbox"><span>By checking this box, you agree to the Advanced AI Safety Addendum</span></label></mat-checkbox></div>';
    const env = envFor({ html: RUN1_PAGE.replace('<div role="main">', `<div role="main">${addendum}`) });
    const clicks = armEnable(env, noForm(env));
    const ctx = liveCtx(env);
    let err = null, result = null;
    try { result = await env.A.handleModelPage(ctx); } catch (e) { err = e; }
    ok(clicks.n === 0 && err && err.name === "BlockedError" && /^extra consent required, not supported/.test(err.message) && ctx.updates.length === 0, "full run: BlockedError before any click, nothing recorded", err ? err.message.slice(0, 120) : JSON.stringify(result));
    env.win.close();
  }

  console.log("--- 14. isAlreadyEnabled(): the Studio text fallback");
  {
    const page = (text) => `<!doctype html><html><body><vai-model-garden-call-to-action-button-stack><a>${text}</a></vai-model-garden-call-to-action-button-stack></body></html>`;
    for (const [text, want] of [["Open in studio", true], ["Open in Agent Studio", true], [" OPEN IN STUDIO ", true], ["Open notebook", false], ["View code", false]]) {
      const env = E.makeEnv({ html: page(text), url: MODEL_URL });
      ok(env.S.model.isAlreadyEnabled() === want, `"${text.trim()}" in the stack: ${want}`);
      env.win.close();
    }
    const env = E.makeEnv({ html: RUN1_PAGE, url: MODEL_URL });
    ok(env.S.model.isAlreadyEnabled() === false && !!env.S.model.enableButton(), "run 1's page before the click: not enabled; Enable found with no stack (F5)");
    env.win.close();
  }

  console.log("--- after Enable: the console's refusal, a blocker, the \"Enable APIs\" dialog");
  {
    const env = envFor();
    armEnable(env, () => setTimeout(() => env.document.getElementById("overlay").insertAdjacentHTML("beforeend", REFUSAL), 50));
    const ctx = liveCtx(env);
    const result = await env.A.handleModelPage(ctx);
    ok(result && result.status === "failed" && /^Enable refused by the console: Action Required: Choose Different Billing Account/.test(result.message) && ctx.state.queue[0].enableCommitted !== true, "refusal dialog: failed with the ENABLE_REFUSED prefix, nothing committed", JSON.stringify(result));
    env.win.close();
  }
  {
    const env = envFor();
    armEnable(env, () => setTimeout(() => env.document.body.insertAdjacentHTML("beforeend", '<div role="alert">You do not have permission to enable this model.</div>'), 50));
    const ctx = liveCtx(env);
    const result = await env.A.handleModelPage(ctx);
    ok(result && result.status === "unverified" && /^Enable clicked but the page then showed a blocker \(missing permission/.test(result.message) && ctx.state.queue[0].enableCommitted === true, "a blocker after the click: unverified (the click happened), enableCommitted", JSON.stringify(result));
    env.win.close();
  }
  {
    const env = envFor();
    const apiClicks = { n: 0 };
    armEnable(env, () => {
      setTimeout(() => {
        env.document.getElementById("overlay").insertAdjacentHTML("beforeend", API_DIALOG);
        const b = env.D.qa("#api button").find((x) => env.D.text(x) === "Enable");
        b.addEventListener("click", () => { apiClicks.n += 1; setTimeout(() => { env.document.getElementById("api").remove(); noForm(env, { snackAt: null })(); }, 30); });
      }, 40);
    });
    const ctx = liveCtx(env);
    const result = await env.A.handleModelPage(ctx);
    ok(apiClicks.n === 1 && result && result.status === "done", "the \"Enable APIs\" dialog after the click is cleared, then the enabled state: done", JSON.stringify(result) + ` api=${apiClicks.n}`);
    env.win.close();
  }

  E.finish("enable no form");
})();

