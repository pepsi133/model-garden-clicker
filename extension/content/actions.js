/*
 * Page handlers: what to do on the model page, the questionnaire and the
 * Agreements page. Each handler receives a context object built by
 * content/main.js:
 *
 *   ctx.runId              nonce of the run this job belongs to
 *   ctx.jobIndex           index into the queue
 *   ctx.job                { projectId, modelSlug, ... } (snapshot)
 *   ctx.settings           questionnaire values + live_mode (snapshot)
 *   ctx.log(msg)           append to the shared log
 *   ctx.mark(label)        log a timing mark: "<label> at +<ms since the job started>"
 *   ctx.step(text)         name the current action for the badge and the popup
 *   ctx.setPhase(phase)    persist current.phase through the worker
 *   ctx.updateJob(fields)  persist whitelisted job fields through the worker; resolves { ok }
 *   ctx.assertMayAct()     rejects unless the run is still this run, not stopped,
 *                          and the tab's ?project= is the job's project
 *   ctx.refresh()          fresh { settings, queue, current, run, running, stopRequested } from storage
 *   ctx.requestStop()      ask the worker to stop the run (the panel's Stop button)
 *
 * A handler returns null when the flow should continue on the next page, or
 * a { status, message } result that ends the job.
 *
 * Step-by-step confirmation (settings.step_by_step): after the questionnaire
 * is filled and valid, and after the terms checkbox is ticked on the
 * Agreements page, awaitConfirmation() turns the badge into a panel with
 * Continue, Skip and Stop and waits (Skip ends the job without clicking
 * Next or Agree and the run moves to the next job; it takes any click, like
 * Stop, because it clicks nothing). Only a click or keyboard activation the
 * browser marks as trusted (event.isTrusted) on Continue counts; it is
 * recorded per job and step, the Agree guard requires a fresh one, and
 * the record is forgotten once its click was made or the step is asked
 * again. The user's own Next is seen as the route leaving the
 * questionnaire; the user's own Agree is seen by a capture-phase listener
 * on the Agree node (S.agreements.onAgreeActivation: a trusted click,
 * which is also what the browser fires for Enter or Space on the focused
 * button), never inferred from a dialog or from key events alone, and once
 * seen the guard refuses the extension's own click so the user's is the
 * only one. While a console dialog is open the wait disables
 * Continue and names the dialog in the panel; the "Enable APIs" dialog is
 * cleared from the wait (a Stop during its close wait ends it at the next
 * poll); a dialog that opens inside the guard, before or during the click
 * record, makes the panel ask again, with the record undone.
 *
 * clickEnableGuarded() is the only function that clicks the model page's
 * Enable button (in some projects it enables the model at once); a dry run
 * never reaches it. clickAgreeGuarded() is the only function in the
 * extension that clicks the Agree button. It re-reads storage and the page immediately before the
 * click and refuses unless every condition in it holds.
 */
(function () {
  if (globalThis.MGC_ACTIONS) return;
  const K = globalThis.MGC;
  const D = globalThis.MGC_DOM;
  const S = globalThis.MGC_SELECTORS;
  const B = globalThis.MGC_BADGE; // badge.js is loaded before this file (manifest content_scripts, test/lib/env.cjs)
  const { PHASE, STATUS, PAGE } = K;
  const T = K.TIMEOUTS;
  const A = {};
  const DRY_RUN_MESSAGE = "dry run: stopped on the Agreements page with the checkbox ticked; Agree was not clicked";
  const SKIP_ENABLE_MESSAGE = "skipped by you before Enable: Enable was not clicked; the model was not enabled or purchased";
  const SKIP_NEXT_MESSAGE = "skipped by you before Next: the model was not enabled (Enable opened the questionnaire); the form was filled and left, Next was not clicked";
  const SKIP_AGREE_MESSAGE = "skipped by you before Agree: the terms checkbox was ticked and left; Agree was not clicked, nothing was purchased";

  /* -------------------------------------------------------- step-by-step */

  const confirmations = new Map(); // "runId|jobIndex|step" -> time of the trusted Continue click

  /**
   * Record a Continue click for a job's step. Only a trusted event (a click
   * or keyboard activation the browser generated: event.isTrusted === true)
   * counts; a synthetic click dispatched by page script is ignored and
   * false is returned.
   */
  A.recordContinue = function (runId, jobIndex, step, event) {
    if (!event || event.isTrusted !== true) return false;
    confirmations.set(`${runId}|${jobIndex}|${step}`, Date.now());
    return true;
  };

  /** Age in ms of the trusted Continue recorded for a job's step, or null when none was. */
  A.continueAge = function (runId, jobIndex, step) {
    const t = confirmations.get(`${runId}|${jobIndex}|${step}`);
    return typeof t === "number" ? Date.now() - t : null;
  };

  /** Forget the trusted Continue of a job's step (after its click, or when the step is asked again). */
  A.clearContinue = function (runId, jobIndex, step) {
    return confirmations.delete(`${runId}|${jobIndex}|${step}`);
  };

  /** Title and text of a visible dialog, for the panel note. */
  function dialogLabel(d) {
    return [d.title, d.text].filter(Boolean).join(": ") || "dialog without text";
  }
  /** The same, naming the element the dialog check matched, for the log (a false block is then diagnosable). */
  function dialogNamed(d) {
    return `${dialogLabel(d)} (element ${d.element || "unknown"})`;
  }

  /**
   * Show the confirmation panel for `step` ("next" | "agree" | "next-job" | "api-enable")
   * and wait. Resolves:
   *   "continue"  after a trusted click on the primary button (recorded
   *               first for the guard);
   *   "user"      when opts.userActed() reports that the user activated the
   *               console's own button (the caller passes the check);
   *   "stop"      when opts.stopEndsJob is true and Stop was clicked (the
   *               caller ends the job and asks the worker to stop after);
   *   "skip"      when opts.skipEndsJob is true and Skip was clicked (the
   *               caller ends the job as skipped-by-you without clicking
   *               and the run moves to the next job);
   *   a { status, message } result when opts.outcome() returns one (the
   *               console settled the step by itself), or when the "Enable
   *               APIs" dialog came back for this job while waiting.
   * Rejects with StoppedError when the run is stopped (the panel's Stop
   * button sends the same stop request as the popup, unless stopEndsJob)
   * or replaced.
   *
   * Every poll also looks at the console's dialogs: the "Enable APIs"
   * dialog is cleared by clearBlockingDialog() and the panel re-shown; any
   * other open dialog disables the primary button and names the dialog in
   * the panel until it closes, so a trusted click never reaches the guard
   * while a dialog is open (a click that lands in the same poll interval as
   * the dialog is dropped). userActed() is checked before a Continue: once
   * the user's own click was seen, a later Continue is ignored.
   *
   * opts: summary, title, continueLabel (default "Continue"),
   * continueAction (data-action, default "continue"), proceedText (log
   * wording after the click), userActed, outcome, stopEndsJob, skipEndsJob
   * (true adds a Skip button between Continue and Stop; Skip takes any
   * click, like Stop, because it clicks nothing and can only end the job;
   * userActed() is still checked first, so the user's own console click in
   * the same poll wins over a Skip), apiDialogIsTheStep (true when the
   * "Enable APIs" dialog is the step being asked, step "api-enable": that
   * dialog is neither cleared nor disables the primary button; any other
   * dialog still disables it). The caller
   * sets the awaiting_confirmation phase around this call (that pauses the
   * worker's watchdog) and the page's phase again after it.
   */
  A.awaitConfirmation = async function (ctx, step, opts) {
    const o = opts || {};
    const label = K.CONFIRM_STEP_LABEL[step] || step;
    const continueLabel = o.continueLabel || "Continue";
    const continueAction = o.continueAction || "continue";
    const userActed = () => typeof o.userActed === "function" && !!o.userActed();
    // The console dialogs that disable the primary button: every visible
    // one, except the "Enable APIs" dialog when it is the step being asked
    // (apiDialogIsTheStep).
    const blockingDialogs = () => {
      const open = S.dialogs.visible();
      if (o.apiDialogIsTheStep !== true || !open.length) return open;
      const api = S.dialogs.findApiEnableDialog();
      return api && api.dialog ? open.filter((d) => d.dialog !== api.dialog) : open;
    };
    let decision = null;
    const buttons = [{
      label: continueLabel, action: continueAction, primary: true,
      onClick: (ev) => {
        if (userActed()) { ctx.log(`ignored ${continueLabel}: you already activated the console's ${label} yourself`); return; }
        const open = blockingDialogs();
        if (open.length) { ctx.log(`ignored ${continueLabel} while a console dialog is open: ${dialogNamed(open[0])}`); return; }
        if (!A.recordContinue(ctx.runId, ctx.jobIndex, step, ev)) { ctx.log(`ignored an untrusted ${continueLabel} click before ${label}`); return; }
        decision = "continue";
      }
    }];
    if (o.skipEndsJob === true) {
      buttons.push({ label: "Skip", action: "skip", onClick: () => { decision = "skip"; } });
    }
    buttons.push({
      label: "Stop", action: "stop",
      onClick: () => {
        if (o.stopEndsJob === true) { decision = "stop"; return; }
        if (typeof ctx.requestStop === "function") ctx.requestStop();
      }
    });
    const spec = { title: o.title || `Step-by-step: ${label}`, summary: o.summary || "", buttons };
    const show = () => B.panel(spec);
    show();
    ctx.log(`confirmation panel shown before ${label}: ${buttons.map((b) => b.label).join(" / ")}`);
    ctx.step(`waiting for your confirmation before ${label}`);
    let lastCheck = 0;
    let blockedBy = null; // label of the dialog the primary button is disabled for
    try {
      for (;;) {
        if (userActed()) {
          ctx.log(`you activated the console's ${label} yourself; continuing`);
          return "user";
        }
        if (typeof o.outcome === "function") {
          const r = o.outcome();
          if (r) return r;
        }
        // An extra consent control or a permission error ends the job at
        // once (no Continue can get past it).
        const blocked = blockerThrottled();
        if (blocked) {
          ctx.log(`${blocked.message}; the job ends here`);
          return blocked;
        }
        const open = blockingDialogs();
        if (open.length) {
          const api = o.apiDialogIsTheStep === true ? null : S.dialogs.findApiEnableDialog();
          if (api && api.dialog && D.isVisible(api.dialog)) {
            ctx.log('"Enable APIs" dialog opened while waiting for your confirmation; clearing it');
            const r = await A.clearBlockingDialog(ctx);
            if (r && typeof r === "object") return r;
            show();
            ctx.log(`confirmation panel shown again before ${label}`);
            blockedBy = null;
            decision = null;
          } else {
            const what = dialogNamed(open[0]);
            if (blockedBy !== what) {
              blockedBy = what;
              B.panelNote(`A console dialog is open: ${dialogLabel(open[0])}. Close it in the console; ${continueLabel} is disabled meanwhile.`);
              B.panelEnable(continueAction, false);
              ctx.log(`a console dialog is open while waiting for your confirmation: ${what}; ${continueLabel} disabled until it closes`);
            }
            if (decision === "continue") { ctx.log(`dropped a ${continueLabel} that arrived while a console dialog was open`); decision = null; }
          }
        } else if (blockedBy !== null) {
          blockedBy = null;
          B.panelNote(null);
          B.panelEnable(continueAction, true);
          ctx.log(`the console dialog closed; ${continueLabel} is enabled again`);
        }
        if (decision === "continue" && !open.length) {
          ctx.log(`${continueLabel} clicked (trusted); ${o.proceedText || `proceeding with ${label}`}`);
          return "continue";
        }
        if (decision === "stop") {
          ctx.log("Stop clicked on the panel; the job ends here and the run stops");
          return "stop";
        }
        if (decision === "skip") {
          ctx.log(`Skip clicked on the panel; the job ends here as ${STATUS.SKIPPED_BY_USER} and the run moves on; ${label} was not clicked`);
          return "skip";
        }
        if (Date.now() - lastCheck >= 1000) {
          // Storage once a second: a Stop (panel or popup) or a replaced run ends the wait.
          lastCheck = Date.now();
          const f = await ctx.refresh();
          if (!f.running || f.stopRequested) throw new D.StoppedError();
          if (!f.run || f.run.runId !== ctx.runId) throw new D.StoppedError("the run this job belongs to is no longer the current run");
        }
        await D.sleep(K.URL_POLL_MS);
      }
    } finally {
      B.closePanel();
    }
  };

  /* -------------------------------------------------------- blockers */

  /**
   * The job's result when the page shows something the extension does not
   * support (selectors.js, S.blockers): a permission error ("missing
   * permission: <excerpt>") or an extra consent control, a dialog or a
   * banner such as the Fable 5.1 "Advanced AI Safety Addendum" (its title
   * or text excerpt). { status: failed, message } or null. Nothing inside
   * it is ever clicked or ticked.
   */
  A.blockerResult = function () {
    // Consent first: a consent banner that also mentions permissions (the
    // addendum asks for the authority to bind the organisation) is
    // reported as the consent control it is.
    const c = S.blockers.consent();
    if (c) {
      const named = c.title ? `"${c.title}": ${c.excerpt}` : c.excerpt;
      return { status: STATUS.FAILED, message: `extra consent required, not supported (${c.where}): ${named}; nothing in it was clicked; accept it by hand in the console, then start the job again` };
    }
    const p = S.blockers.permission();
    if (p) return { status: STATUS.FAILED, message: `missing permission: ${p.excerpt || p.title || p.where}` };
    return null;
  };

  // Every wait of the flow (D.waitFor) checks for a blocker and ends at once
  // with a BlockedError, instead of running to its timeout. The check reads
  // the whole document, so it runs at most once per BLOCKER_CHECK_MS (one
  // poll at the default poll interval), not on every poll of a faster wait.
  const BLOCKER_CHECK_MS = 250;
  let lastBlockerCheck = 0;
  function blockerThrottled() {
    if (Date.now() - lastBlockerCheck < BLOCKER_CHECK_MS) return null;
    lastBlockerCheck = Date.now();
    return A.blockerResult();
  }
  D.interrupt = function () {
    const r = blockerThrottled();
    if (r) throw new D.BlockedError(r.message);
  };

  /** The blocker's message, or null: what the Agree guard's `refuse` option is given. */
  function blockerMessage() {
    const r = A.blockerResult();
    return r ? r.message : null;
  }

  /**
   * The unthrottled check, run right before every action (the "Enable
   * APIs" dialog's Enable, Enable, each dropdown and the AUP radio, Next,
   * the terms tick, the call into the Agree guard): a blocker that a
   * throttled wait missed, or whose error a wait swallowed, still stops
   * the action. Throws BlockedError (fatal: the job fails, no retry).
   */
  A.assertNoBlocker = function () {
    const r = A.blockerResult();
    if (r) throw new D.BlockedError(r.message);
  };

  async function waitForPageOtherThan(page) {
    await D.waitFor(() => S.detectPage() !== page, { timeout: T.NAV, what: `page change away from ${page}` });
  }

  /* -------------------------------------------------------- blocking dialog */

  /**
   * Pre-action step, run before every page's actions and again after each
   * navigation: clear the "Enable APIs" modal if it is showing.
   *
   * The first time it is seen for a job its own Enable button is clicked
   * and the dialog is waited out (it closes once the API is enabled,
   * observed 8 s). If it is seen again for the same job the job fails:
   * enabling the API did not take. The "seen" memory lives in the content
   * script (a reload would lose it, but nothing here reloads).
   *
   * Before any click the project's API-enablement policy decides
   * (MGC.apiEnablePolicyFor with ctx.settings and the job's project, logged
   * with its source and the API the dialog names): "enable" clicks as
   * described here; "never" ends the job failed, naming the API, with no
   * click; "ask" shows a panel (Enable the API / Skip / Stop, step
   * api-enable, whatever the step-by-step setting) and clicks only after a
   * trusted click on Enable the API; Skip ends the job skipped-by-you with
   * no click; the dialog closing by itself (your own Enable or Cancel in
   * the console) returns "cleared". Every caller (the page loop's
   * pre-action step, the model handler, the confirmation wait) goes through
   * here, so each honours the policy. A check-only run never calls it.
   *
   * Returns "none" (no dialog), "cleared", or a { status, message } result
   * that ends the job. The Enable click goes through D.click(), which
   * refuses anything containing "agree", and the button text is matched
   * exactly against "Enable".
   */
  const apiDialogSeen = new Set(); // "runId|jobIndex"

  /** A check-only run's result for a visible "Enable APIs" dialog (main.js's pre-action step and the model handler). */
  A.CHECK_ONLY_DIALOG_MESSAGE = 'not enabled: the console asks to enable the Agent Platform API first ("Enable APIs" dialog); nothing was clicked (check only)';

  /** What the dialog asks to enable: its body text (160 characters at most), else its title, else the Agent Platform API. */
  function apiNameOf(found) {
    const text = String((found && found.text) || "").trim();
    if (text) return text.slice(0, 160);
    const title = String((found && found.title) || "").trim();
    return title ? title.slice(0, 160) : "the Agent Platform API";
  }

  /**
   * The "ask" policy: the panel (step api-enable) over the visible dialog.
   * Returns "continue" (a trusted click on Enable the API), "cleared" (the
   * dialog closed by itself or by your own Enable or Cancel in the
   * console), or a { status, message } result that ends the job (Skip, or
   * a blocker seen during the wait). Stop rejects with StoppedError. The
   * phase is awaiting_confirmation(api-enable) during the wait (the
   * watchdog pauses) and the earlier one after it.
   */
  async function askApiEnable(ctx, project, api) {
    const before = typeof ctx.refresh === "function" ? await ctx.refresh() : null;
    const cur = before && before.current ? before.current : null;
    const prevPhase = cur ? cur.phase : null;
    const prevAwaiting = cur ? cur.awaiting : null;
    if (typeof ctx.setPhase === "function") await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, K.CONFIRM_STEP.API_ENABLE);
    const dialogGone = () => {
      const d = S.dialogs.findApiEnableDialog();
      return !d || !d.dialog || !D.isVisible(d.dialog);
    };
    const how = await A.awaitConfirmation(ctx, K.CONFIRM_STEP.API_ENABLE, {
      title: "The console asks to enable an API",
      summary: `The console asks to enable ${api} in ${project}. Enable the API clicks the dialog's Enable button, which changes the project's service configuration. Skip ends this job without clicking and the run moves on. Stop ends the run.`,
      continueLabel: "Enable the API",
      continueAction: "api-enable",
      proceedText: `clicking Enable in the "Enable APIs" dialog for ${project}`,
      userActed: dialogGone,
      skipEndsJob: true,
      apiDialogIsTheStep: true
    });
    if (typeof ctx.setPhase === "function") {
      // Back to the earlier phase: inside another wait that is the same
      // awaiting step again (its watchdog stays paused); before any page
      // phase was set (none or navigate) the model page's.
      if (prevPhase === PHASE.AWAITING_CONFIRMATION) await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, prevAwaiting);
      else if (!prevPhase || prevPhase === PHASE.NAVIGATE) await ctx.setPhase(PHASE.MODEL);
      else await ctx.setPhase(prevPhase);
    }
    return how;
  }

  A.clearBlockingDialog = async function (ctx) {
    let found = S.dialogs.findApiEnableDialog();
    if (!found || !found.dialog || !D.isVisible(found.dialog)) return "none";

    const key = `${ctx.runId}|${ctx.jobIndex}`;
    if (apiDialogSeen.has(key)) {
      return { status: STATUS.FAILED, message: '"Enable APIs" dialog reappeared after its Enable was clicked; giving up on this job' };
    }
    // The project's API-enablement policy (options page): enable, ask or never.
    const project = (ctx.job && ctx.job.projectId) || "(unknown project)";
    const { policy, source } = K.apiEnablePolicyFor(ctx.settings, ctx.job && ctx.job.projectId);
    const api = apiNameOf(found);
    ctx.log(`API policy for ${project}: ${policy} (${source}); the console asks to enable ${api}`);
    if (policy === "never") {
      return { status: STATUS.FAILED, message: `API enablement required outside the extension: the console asks to enable ${api} in ${project} and this project's policy is never, so the dialog's Enable was not clicked; enable the API with your own tooling, then run the pair again` };
    }
    if (policy === "ask") {
      const how = await askApiEnable(ctx, project, api);
      if (how && typeof how === "object") return how; // a blocker ended the wait
      if (how === "skip") {
        return { status: STATUS.SKIPPED_BY_USER, message: `skipped by you at the "Enable APIs" dialog for ${project}: nothing was clicked` };
      }
      if (how === "user") {
        ctx.log('the "Enable APIs" dialog is no longer visible (you clicked Enable or Cancel in the console yourself); nothing was clicked; checking the page again');
        return "cleared";
      }
      // "continue": the dialog may have re-rendered during the wait.
      found = S.dialogs.findApiEnableDialog();
      if (!found || !found.dialog || !D.isVisible(found.dialog)) {
        A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.API_ENABLE);
        ctx.log('the "Enable APIs" dialog closed as you confirmed; nothing was clicked; checking the page again');
        return "cleared";
      }
      ctx.log(`you confirmed the API enablement: clicking Enable in the "Enable APIs" dialog for ${project}`);
    }
    const btn = found.enableButton;
    if (!btn || D.text(btn) !== "Enable") {
      throw new Error('dialogs.findApiEnableDialog() must return an enableButton whose text is exactly "Enable"');
    }
    await ctx.assertMayAct();
    // Never enable an API while the page shows a permission error or an
    // extra consent control (this covers every caller: the page loop, the
    // model handler and the step-by-step panel's wait).
    A.assertNoBlocker();
    apiDialogSeen.add(key);
    if (policy === "ask") A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.API_ENABLE); // the confirmation is used by this click
    D.click(btn);
    ctx.log('"Enable APIs" dialog: clicked Enable, waiting for it to close');
    // The close wait can last api_dialog_close_ms (120 s by default); a Stop
    // or a replaced run is read from storage on every poll so it ends the
    // wait at the next poll, not after the full budget.
    await D.waitFor(async () => {
      const again = S.dialogs.findApiEnableDialog();
      if (!again || !again.dialog || !D.isVisible(again.dialog)) return true;
      if (typeof ctx.refresh === "function") {
        const f = await ctx.refresh();
        if (!f.running || f.stopRequested) throw new D.StoppedError();
        if (!f.run || f.run.runId !== ctx.runId) throw new D.StoppedError("the run this job belongs to is no longer the current run");
      }
      return false;
    }, { timeout: T.API_DIALOG_CLOSE, what: '"Enable APIs" dialog to close' });
    ctx.log('"Enable APIs" dialog closed');
    return "cleared";
  };

  /* -------------------------------------------------------- model page */

  const enableClicks = new Set(); // "runId|jobIndex" whose Enable was clicked (by the guard, or by the user) in this document
  const DRY_RUN_ENABLE_MESSAGE = "dry run: stopped before Enable; in some projects the Enable click enables the model, so a dry run never clicks it";

  /**
   * Wait for the model page to show the enabled state or an Enable button
   * that can be clicked (present, enabled, no "Enable APIs" dialog), with
   * no extra delay. A disabled Enable is never returned; when it sits next
   * to an unchecked checkbox in the page's main content (the consent
   * control some model pages render, see docs/BACKLOG.md) the job fails at
   * once with a message naming the manual step, instead of waiting out
   * model_ready_ms three times.
   *
   * The "already enabled" state (the Studio link with no Enable wrapper)
   * must hold across polls for K.enabledConfirmMs() (two poll intervals, at
   * least 500 ms): during the shell's render the Studio link can appear a
   * poll before the request-access button does, and a single sighting
   * would skip a job that needed its Enable click.
   *
   * Before any of that the URL's model slug must be the job's: a document
   * that is still on another model's page (the finished job's, before the
   * worker's navigation lands) is never judged or clicked for this job.
   *
   * Check only (ctx.checkOnly, the run snapshot's box, a dry run): the same
   * detection, then the job ends without a click: the enabled state is
   * skipped "(check only)", an offered Enable button or a visible "Enable
   * APIs" dialog is not-enabled. The dialog is never cleared.
   * Returns { enabled: true } or { btn }.
   */
  async function waitForModelState(ctx) {
    let found = null;
    let enabledSince = null; // time of the first poll that saw the enabled state, reset when it goes away
    for (let pass = 0; pass < 2 && !found; pass++) {
      let seen;
      try {
        seen = await D.waitFor(() => {
          if (S.model.isAlreadyEnabled()) {
            if (enabledSince === null) { enabledSince = Date.now(); return null; }
            return Date.now() - enabledSince >= K.enabledConfirmMs() ? { enabled: true } : null;
          }
          enabledSince = null;
          const btn = S.model.enableButton();
          if (!btn) return null;
          if (D.isDisabled(btn)) {
            const box = S.model.uncheckedCheckbox();
            if (box) {
              throw new D.FatalError(`Enable is disabled on the model page next to an unchecked consent checkbox ("${D.text(box).slice(0, 160)}"); the model page needs a manual step: tick it by hand in the console, then start the job again`);
            }
            return null;
          }
          const dialog = S.dialogs.findApiEnableDialog();
          if (dialog && dialog.dialog && D.isVisible(dialog.dialog)) return { dialog: true };
          return { btn };
        }, { timeout: T.MODEL_READY, what: "Enable button (enabled, no dialog) or enabled state" });
      } catch (err) {
        // The URL is the model page's but nothing of the model page rendered
        // (the console's error page for a project that does not exist or
        // cannot be opened): the same timeout, retried like any other, but
        // the message names the project so a "gave up" result says why.
        if (err instanceof D.TimeoutError && !S.model.hasShell()) {
          throw new Error(`the model page for project "${ctx.job.projectId}" showed neither an Enable button nor the enabled state within ${Math.round(T.MODEL_READY / 1000)} s and rendered no model page content at all: the project may not exist, you may lack access to it, or the ID may be misspelt`);
        }
        throw err;
      }
      if (seen.dialog && ctx.checkOnly === true) {
        return { result: { status: STATUS.NOT_ENABLED, message: A.CHECK_ONLY_DIALOG_MESSAGE } };
      }
      if (seen.dialog) {
        // The dialog opened while this handler was waiting; clear it here
        // instead of waiting for the next tick's pre-action step.
        const r = await A.clearBlockingDialog(ctx);
        if (r && typeof r === "object") return { result: r };
        continue;
      }
      found = seen;
    }
    if (!found) throw new Error('"Enable APIs" dialog kept the model page busy');
    return found;
  }

  /** Record that the Enable click enabled the model or may have (a possible purchase, as agreeClicked is). */
  async function recordEnableCommitted(ctx) {
    const rec = await ctx.updateJob({ enableCommitted: true });
    if (!rec || !rec.ok) ctx.log("could not record on the job that the Enable click may have enabled the model (stale run or tab)");
  }

  /**
   * The model page of a job whose Enable click is already on record (a
   * reload, a new document, or a second pass after the "Enable APIs"
   * dialog cleared the loop's memory). Nothing is clicked. The enabled
   * state, held for K.enabledConfirmMs(), ends the job done; anything else
   * (an Enable button, nothing at all, an error) ends it unverified. Both
   * record enableCommitted, so the pair is never queued again by the
   * cross-run guard. Never "skipped": the click was this job's.
   */
  async function judgeEnableOnRecord(ctx) {
    ctx.log("the Enable click is already on record for this job; the model page is judged and Enable is never clicked again");
    let enabledSince = null;
    let buttonSince = null;
    let seen;
    try {
      seen = await D.waitFor(() => {
        if (S.model.isAlreadyEnabled()) {
          buttonSince = null;
          if (enabledSince === null) enabledSince = Date.now();
          return Date.now() - enabledSince >= K.enabledConfirmMs() ? { enabled: true } : null;
        }
        enabledSince = null;
        if (S.model.enableButton()) {
          if (buttonSince === null) buttonSince = Date.now();
          return Date.now() - buttonSince >= K.enabledConfirmMs() ? { button: true } : null;
        }
        buttonSince = null;
        return null;
      }, { timeout: T.MODEL_READY, what: "the enabled state or the Enable button (Enable already clicked for this job)", interrupt: false });
    } catch (err) {
      seen = { error: err instanceof D.TimeoutError ? `neither the enabled state nor the Enable button showed within ${Math.round(T.MODEL_READY / 1000)} s` : err.message };
    }
    await recordEnableCommitted(ctx);
    if (seen.enabled) {
      ctx.mark("model page shows the enabled state (Enable clicked earlier for this job)");
      return { status: STATUS.DONE, message: "enabled: Enable was clicked earlier for this job and the enabled state is now seen on the model page (no questionnaire)" };
    }
    const what = seen.button ? "the model page shows the Enable button again" : seen.error;
    return { status: STATUS.UNVERIFIED, message: `Enable was already clicked for this job but ${what}; the click may have enabled the model; check manually` };
  }

  /**
   * After the guarded Enable click (or the user's own, step-by-step): wait
   * up to enable_confirm_ms for the first of
   *   - the route leaving the model page: the questionnaire flow goes on
   *     (null is returned, nothing more is recorded);
   *   - the enabled state, held for K.enabledConfirmMs(): done;
   *   - the success snackbar ("The model is enabled successfully."): done,
   *     after up to ENABLE_SNACKBAR_GRACE_MS more for the wrapper swap;
   *   - the console's refusal dialog (S.agreements.failureDialogs, the
   *     refusal shape only, opened after the click): failed with
   *     "Enable refused by the console: ..."; any other error dialog is
   *     logged and the wait goes on;
   *   - a blocker on the page: unverified (the click happened);
   *   - the timeout: unverified.
   * The "Enable APIs" dialog, if it opens, is cleared and the wait goes on.
   * Every exit is a returned result: no error leaves this function, since
   * the loop retries a page after an error and the click happened. Every
   * result but the questionnaire route and the refusal records
   * enableCommitted.
   */
  async function judgeEnableOutcome(ctx, who, dialogsBefore, successBefore) {
    const deadline = Date.now() + T.ENABLE_CONFIRM;
    const secs = Math.round(T.ENABLE_CONFIRM / 1000);
    let enabledSince = null;
    let snackAt = null;
    let progressLogged = false;
    const ignored = new Set();
    let outcome = null;
    try {
      while (!outcome) {
        const left = deadline - Date.now();
        let r;
        try {
          r = await D.waitFor(() => {
            if (S.detectPage() !== PAGE.MODEL) return { left: true };
            if (!progressLogged && S.model.enableProgressSnackbar()) {
              progressLogged = true;
              ctx.log(`the console shows "${D.text(S.model.enableProgressSnackbar()).slice(0, 120)}": the click was accepted`);
            }
            const snack = S.model.enableSuccessSnackbar();
            if (snack && snack !== successBefore && snackAt === null) {
              snackAt = Date.now();
              ctx.log(`the console reports "${D.text(snack).slice(0, 120)}"; waiting up to ${K.ENABLE_SNACKBAR_GRACE_MS / 1000} s for the model page to show the enabled state`);
            }
            if (S.model.isAlreadyEnabled()) {
              if (enabledSince === null) enabledSince = Date.now();
              else if (Date.now() - enabledSince >= K.enabledConfirmMs()) return { enabled: true };
            } else enabledSince = null;
            if (snackAt !== null && Date.now() - snackAt >= K.ENABLE_SNACKBAR_GRACE_MS) return { snackbar: true };
            for (const f of S.agreements.failureDialogs()) {
              if (dialogsBefore.has(f.dialog)) continue;
              const detail = [f.title, f.text].filter(Boolean).join(": ") || "error dialog without text";
              if (f.refusal) return { failure: f, detail };
              if (!ignored.has(f.dialog)) {
                ignored.add(f.dialog);
                ctx.log(`an error dialog that is not the console's refusal opened after Enable: "${detail}"; the wait goes on`);
              }
            }
            const api = S.dialogs.findApiEnableDialog();
            if (api && api.dialog && D.isVisible(api.dialog)) return { apiDialog: true };
            const blocked = blockerThrottled();
            if (blocked) return { blocked };
            return null;
          }, { timeout: Math.max(0, left), what: "the questionnaire, the enabled state or the console's answer after Enable", interrupt: false });
        } catch (err) {
          if (err instanceof D.TimeoutError && snackAt !== null) { r = { snackbar: true }; } else throw err;
        }
        if (r.apiDialog) {
          ctx.log('"Enable APIs" dialog opened after the Enable click; clearing it, then the wait goes on');
          const c = await A.clearBlockingDialog(ctx);
          if (c && typeof c === "object") r = { blocked: { message: c.message } };
          else continue;
        }
        outcome = r;
      }
    } catch (err) {
      await recordEnableCommitted(ctx);
      const why = err instanceof D.TimeoutError
        ? `neither the questionnaire nor the enabled state appeared within ${secs} s`
        : `an error ended the wait for its outcome (${err.message})`;
      return { status: STATUS.UNVERIFIED, message: `${who} but ${why}; in some projects the Enable click enables the model at once; check manually` };
    }
    if (outcome.left) {
      ctx.mark("left the model page");
      // The questionnaire route commits nothing yet (K.enablePending): leave
      // phase model_enable at once, so an "Enable APIs" dialog that stays
      // open across the route change is not judged as a pending Enable.
      if (S.detectPage() === PAGE.QUESTIONNAIRE) await ctx.setPhase(PHASE.QUESTIONNAIRE);
      return null;
    }
    if (outcome.failure) {
      ctx.log(`console refused Enable: ${outcome.detail}`);
      return { status: STATUS.FAILED, message: `Enable refused by the console: ${outcome.detail}` };
    }
    await recordEnableCommitted(ctx);
    if (outcome.blocked) {
      return { status: STATUS.UNVERIFIED, message: `${who} but the page then showed a blocker (${outcome.blocked.message}); the click may have enabled the model; check manually` };
    }
    if (outcome.enabled) {
      ctx.mark("model page shows the enabled state after Enable; job done");
      return { status: STATUS.DONE, message: `enabled: ${who} and the enabled state seen on the model page (no questionnaire)` };
    }
    ctx.mark("success snackbar after Enable; job done");
    return { status: STATUS.DONE, message: `enabled: ${who} and the console reported "The model is enabled successfully." (no questionnaire)` };
  }

  /**
   * Model page. The URL's model slug must be the job's first: a document
   * that is still on another model's page (the finished job's, before the
   * worker's navigation lands) is never judged or clicked for this job.
   *
   * Then, in order:
   *   1. Re-entry: with the job's Enable click on record (enableClicked),
   *      nothing is clicked; judgeEnableOnRecord() ends the job.
   *   2. The wait for the enabled state (job skipped) or an Enable button
   *      that can be clicked (waitForModelState).
   *   3. Dry run: the job ends dry-run before Enable. In some projects the
   *      Enable click enables the model at once (no questionnaire, Phase 0
   *      run 1), so a dry run never clicks it (decision D1, option 1).
   *   4. Full run: with step-by-step on, a panel waits for a trusted
   *      Continue before Enable (the user's own Enable click is watched and
   *      judged instead). The click goes through clickEnableGuarded(), the
   *      only code that clicks the model page's Enable, in phase
   *      model_enable (its own watchdog budget).
   *   5. judgeEnableOutcome(): the questionnaire route continues the flow;
   *      the enabled state or the success snackbar ends the job done;
   *      anything unclear ends it unverified, never failed.
   */
  A.handleModelPage = async function (ctx) {
    const urlSlug = S.urlModelSlug();
    if (!urlSlug || urlSlug !== ctx.job.modelSlug) {
      throw new D.FatalError(`model page is for "${urlSlug || "no model"}", not the job's "${ctx.job.modelSlug}"`);
    }
    const before = await ctx.refresh();
    const record = before && before.queue && before.queue[ctx.jobIndex];
    if ((record && record.enableClicked === true) || enableClicks.has(`${ctx.runId}|${ctx.jobIndex}`)) {
      // The click is on record and its outcome unknown: judge it in phase
      // model_enable, so a Stop, a closed tab or the watchdog during the
      // judgement counts the click as pending (unverified, remembered).
      await ctx.setPhase(PHASE.MODEL_ENABLE);
      return judgeEnableOnRecord(ctx);
    }
    await ctx.setPhase(PHASE.MODEL);

    const found = await waitForModelState(ctx);
    if (found.result) return found.result;
    if (found.enabled) {
      ctx.mark("model page shows the enabled state");
      return { status: STATUS.SKIPPED, message: ctx.checkOnly === true ? "skipped: already enabled (check only)" : "skipped: already enabled" };
    }
    if (ctx.checkOnly === true) {
      ctx.mark("model page offers the Enable button (check only: not clicked)");
      return { status: STATUS.NOT_ENABLED, message: "not enabled: the Enable button is offered; nothing was clicked (check only)" };
    }

    if (ctx.settings.live_mode !== true || (before && before.run && before.run.live === false)) {
      ctx.mark("dry run: stopped before Enable");
      return { status: STATUS.DRY_RUN, message: DRY_RUN_ENABLE_MESSAGE };
    }

    await ctx.assertMayAct();
    A.assertNoBlocker();
    const stepByStep = ctx.settings.step_by_step === true;
    const job = (record && record.projectId ? record : null) || ctx.job;
    let byUser = false;
    let userEnable = null; // { at, how } once the user activated the console's Enable
    let dialogsBefore = new Set(S.dialogs.all());
    let successBefore = S.model.enableSuccessSnackbar();
    const unwatch = stepByStep ? S.model.onEnableActivation((how) => { if (!userEnable) userEnable = { at: Date.now(), how }; }) : () => {};
    try {
      if (stepByStep) {
        for (let ask = 0; ; ask++) {
          await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, K.CONFIRM_STEP.ENABLE);
          const how = await A.awaitConfirmation(ctx, K.CONFIRM_STEP.ENABLE, {
            summary: `FULL RUN: Continue clicks Enable. In some projects this enables ${job.modelName || job.modelSlug} for ${job.projectId} at once, with no questionnaire; the project can be billed for its use. Skip ends this job without clicking Enable and the run moves on. Stop ends the run. Click one of them, not the console's Enable as well.`,
            userActed: () => userEnable !== null,
            skipEndsJob: true
          });
          await ctx.setPhase(PHASE.MODEL_ENABLE);
          if (how && typeof how === "object") return how;
          if (how === "skip" && userEnable === null) return { status: STATUS.SKIPPED_BY_USER, message: SKIP_ENABLE_MESSAGE };
          if (how === "user" || userEnable !== null) { byUser = true; break; }
          await ctx.assertMayAct();
          A.assertNoBlocker();
          dialogsBefore = new Set(S.dialogs.all());
          successBefore = S.model.enableSuccessSnackbar();
          ctx.step("clicking Enable");
          ctx.mark("action started: click Enable");
          try {
            await A.clickEnableGuarded(ctx, { refuse: () => (userEnable !== null ? "you activated the console's Enable yourself" : blockerMessage()) });
            ctx.mark("action done: Enable clicked");
            break;
          } catch (err) {
            if (userEnable !== null && err instanceof D.ForbiddenClickError) {
              ctx.log(`the guard refused (${err.message}) after you activated the console's Enable yourself; judging that click's outcome`);
              byUser = true;
              break;
            }
            const blocked = blockerMessage();
            if (blocked) throw new D.BlockedError(blocked);
            const current = await ctx.refresh();
            const rec = current.queue && current.queue[ctx.jobIndex];
            const recordClean = !(rec && rec.enableClicked);
            if (err instanceof D.ForbiddenClickError && recordClean && (err.dialogOpen === true || err.recordCleared === true) && ask < 4) {
              A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.ENABLE);
              ctx.log(`${err.message}; asking for your confirmation again`);
              continue;
            }
            throw err;
          }
        }
        if (byUser) {
          enableClicks.add(`${ctx.runId}|${ctx.jobIndex}`);
          const rec = await ctx.updateJob({ enableClicked: true, enableClickedByUser: true });
          if (!rec || !rec.ok) ctx.log("could not record your Enable activation on the job (stale run or tab)");
          ctx.mark(`Enable activated by you (${userEnable ? userEnable.how : "click"}); judging its outcome`);
        }
      } else {
        await ctx.setPhase(PHASE.MODEL_ENABLE);
        dialogsBefore = new Set(S.dialogs.all());
        successBefore = S.model.enableSuccessSnackbar();
        ctx.step("clicking Enable");
        ctx.mark("action started: click Enable");
        try {
          await A.clickEnableGuarded(ctx, { refuse: blockerMessage });
        } catch (err) {
          // A dialog that opened just before the click (the "Enable APIs"
          // one, cleared by the loop's pre-action step), or a re-render
          // during the record round trip: no click was made and the record
          // was undone, so the page is tried again like any slow page.
          if (err instanceof D.ForbiddenClickError && !blockerMessage() && (err.dialogOpen === true || err.recordCleared === true)) {
            throw new Error(`Enable not clicked: ${err.message}`);
          }
          throw err;
        }
        ctx.mark("action done: Enable clicked");
      }
    } finally {
      unwatch();
    }
    return judgeEnableOutcome(ctx, byUser ? "Enable clicked by you" : "Enable clicked", dialogsBefore, successBefore);
  };

  /* -------------------------------------------------------- questionnaire */

  A.handleQuestionnaire = async function (ctx) {
    await ctx.setPhase(PHASE.QUESTIONNAIRE);
    const s = ctx.settings;

    // The URL names the model and the Marketplace product this questionnaire
    // belongs to. The product id is what the Agreements page is served
    // under, so it is recorded on the job and checked again before Agree.
    // A URL whose model= parameter is missing or unparsable is fatal: the
    // product id it carries cannot be tied to the job's model, so nothing is
    // recorded and Next is not clicked.
    const id = S.questionnaire.identity();
    if (!id.modelSlug) throw new D.FatalError("questionnaire URL carries no parsable model= parameter; cannot tie its product id to the job's model");
    if (id.modelSlug !== ctx.job.modelSlug) {
      throw new D.FatalError(`questionnaire is for model "${id.modelSlug}", not the job's "${ctx.job.modelSlug}"`);
    }
    if (!id.productId) throw new D.FatalError("questionnaire URL carries no Marketplace product id (mp parameter)");
    const rec = await ctx.updateJob({ productId: id.productId });
    if (!rec || !rec.ok) throw new D.FatalError("could not record the product id on the job (stale run or tab)");

    let nameInput;
    try {
      nameInput = await D.waitFor(() => S.questionnaire.businessName(), { timeout: T.FORM_READY, what: "questionnaire form" });
    } catch (err) {
      // A plain timeout is retried by the page loop (a slow page). Two
      // shapes are not: the body shows another page's shell and not the
      // questionnaire's (the URL changed but the console rendered something
      // else), or the questionnaire's own shell rendered without the hook
      // the field is found by (the console renamed it). Both halt the job
      // at once naming the page and the locator; nothing is clicked.
      if (err instanceof D.TimeoutError) {
        const secs = Math.round(T.FORM_READY / 1000);
        const shown = S.detectPageByDom();
        if (shown !== PAGE.UNKNOWN && shown !== PAGE.QUESTIONNAIRE) {
          throw new D.FatalError(`the questionnaire URL is open but after ${secs} s the page body shows the ${shown} page's shell and not the questionnaire's (raf-form RequestAccessFormGroup or cfc-panel-footer.mg-questionnaire-footer); the console changed the questionnaire page: see docs/MAINTENANCE.md`);
        }
        if (S.questionnaire.hasShell()) {
          throw new D.FatalError(`the questionnaire rendered (its raf-form or footer is present) but its business name input was not found by raf-runtime-form-element[raf-name="businessName"] within ${secs} s; the console renamed the field: see docs/MAINTENANCE.md (questionnaire.businessName)`);
        }
      }
      throw err;
    }
    await ctx.assertMayAct();
    ctx.step("filling the questionnaire");
    ctx.mark("action started: fill the questionnaire");

    D.setInputValue(nameInput, s.business_name);
    D.setInputValue(S.questionnaire.businessWebsite(), s.business_website);
    D.setInputValue(S.questionnaire.contactEmail(), s.contact_email);
    ctx.log("filled text fields");

    // The three dropdowns are <cfc-select> hosts; D.selectOption opens the
    // inner trigger and picks the mat-option in the overlay by visible text.
    // Every option list the panel offers is logged once, so the log of a
    // run is the record of the console's current option texts
    // (extension/common/option-lists.js is filled from it).
    // A stored value the panel does not offer is deterministic, so the job
    // fails at once (no retry) naming the field and the offered options.
    const pick = async (name, host, value) => {
      A.assertNoBlocker();
      try {
        await D.selectOption(host, value, { onOptions: (names) => ctx.log(`select "${name}" offers ${names.length} options: ${names.join(" | ")}`) });
      } catch (err) {
        if (err instanceof D.NoOptionError) {
          throw new D.FatalError(`questionnaire select "${name}" has no option "${err.wanted}" (fix it in the options page); the console offers: ${err.options.join(" | ")}`);
        }
        throw err;
      }
    };
    await pick("headquarters", S.questionnaire.headquarters(), s.headquarters);
    await pick("industry", S.questionnaire.industry(), s.industry);
    await pick("intended_users", S.questionnaire.intendedUsers(), s.intended_users);
    ctx.log("picked select options");

    D.setInputValue(S.questionnaire.useCases(), s.use_cases);

    const wantYes = K.aupYes(s);
    A.assertNoBlocker();
    D.chooseMatRadio(S.questionnaire.aupRadioGroup(), wantYes ? "Yes" : "No");

    // The details field is hidden by the console once "No" is chosen, so it
    // is only filled after a "Yes" (the options page requires it then).
    if (wantYes && s.aup_details) {
      // A missing details field is tolerated; a blocker seen during the
      // wait is not swallowed with it.
      const details = await D.waitFor(() => S.questionnaire.aupDetails(), { timeout: 5000, what: "AUP details field" })
        .catch((err) => { if (err instanceof D.BlockedError) throw err; return null; });
      if (details) D.setInputValue(details, s.aup_details);
      else ctx.log("AUP details field not present; skipped");
    }

    // Next is always enabled and submits the request-access form, so the
    // form must be valid before it is clicked: a field the console rejects
    // (website without scheme, malformed email) fails the job here instead
    // of being submitted three times.
    try {
      await D.waitFor(() => S.questionnaire.invalidFields().length === 0, { timeout: T.FORM_VALID, what: "all questionnaire fields valid" });
    } catch (err) {
      if (!(err instanceof D.TimeoutError)) throw err;
      const bad = S.questionnaire.invalidFields().map((f) => f.rafName + (f.error ? ` (${f.error})` : "")).join(", ");
      throw new D.FatalError(`questionnaire has invalid fields, not clicking Next: ${bad}`);
    }

    await ctx.assertMayAct();
    await D.waitFor(() => {
      const b = S.questionnaire.nextButton();
      return b && !D.isDisabled(b) ? b : null;
    }, { timeout: T.NEXT_BUTTON, what: "enabled Next button" });

    // Step-by-step: the form is filled and valid; wait for Continue (or for
    // the user's own Next click, seen as the route leaving the questionnaire).
    if (s.step_by_step === true) {
      await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, K.CONFIRM_STEP.NEXT);
      const how = await A.awaitConfirmation(ctx, K.CONFIRM_STEP.NEXT, {
        summary: `The questionnaire for ${ctx.job.modelSlug} in ${ctx.job.projectId} is filled and valid. Continue clicks Next, which submits the request-access form and opens the Agreements page. Skip ends this job without clicking Next and the run moves to the next job. Stop ends the run.`,
        userActed: () => S.detectPage() !== PAGE.QUESTIONNAIRE,
        skipEndsJob: true
      });
      await ctx.setPhase(PHASE.QUESTIONNAIRE);
      if (how && typeof how === "object") return how; // the wait ended the job (a blocker, or the "Enable APIs" dialog came back)
      if (how === "user") { ctx.mark("left the questionnaire (Next clicked by you)"); return null; }
      if (how === "skip") return { status: STATUS.SKIPPED_BY_USER, message: SKIP_NEXT_MESSAGE };
      await ctx.assertMayAct();
    }
    // The node is looked up again: the page may have re-rendered during the wait.
    const next = await D.waitFor(() => {
      const b = S.questionnaire.nextButton();
      return b && !D.isDisabled(b) ? b : null;
    }, { timeout: T.NEXT_BUTTON, what: "enabled Next button" });
    A.assertNoBlocker();
    ctx.step("clicking Next");
    ctx.mark("action started: click Next");
    D.click(next);
    ctx.mark("action done: Next clicked");
    await waitForPageOtherThan(PAGE.QUESTIONNAIRE);
    ctx.mark("left the questionnaire");
    return null;
  };

  /* -------------------------------------------------------- agreements */

  /**
   * Why the Agreements URL in the tab is not the one for `job`, or null
   * when it is: it must be an Anthropic Marketplace agreements page for the
   * job's project and for the product id recorded on the questionnaire.
   * Decided from the URL alone, so it holds from the first tick after the
   * route change, before the page body renders.
   */
  function agreementsUrlMismatch(job) {
    if (!job || !job.projectId || !job.modelSlug) return "job record in storage is incomplete";
    const page = S.agreements.identity();
    if (!page.anthropic) return "page is not an Anthropic Marketplace agreements page";
    if (page.projectId !== job.projectId) return `page project "${page.projectId}" is not the job's project "${job.projectId}"`;
    if (!job.productId) return "no Marketplace product id was recorded for this job on the questionnaire";
    if (page.productId !== job.productId) return `page product "${page.productId}" is not the job's product "${job.productId}"`;
    return null;
  }

  /** True when the rendered page names the job's model (exact version). */
  function pageNamesModel(job) {
    return S.agreements.mentionsModel(job.modelSlug) || !!(job.modelName && S.agreements.mentionsModel(job.modelName));
  }

  /**
   * Why the Agreements page, whose shell has rendered, is missing a control
   * the handler needs, or null when both are there: the page is then not
   * waited for any longer, since a renamed hook does not come back, and the
   * message names the page and every locator that was tried.
   */
  function agreementsControlsMissing(secs) {
    if (!S.agreements.hasShell()) return null;
    const missing = [];
    if (!S.agreements.termsCheckbox()) missing.push("the terms checkbox (mat-checkbox.p6ntest-mp-agreements-body-tos-checkbox or mp-agreements-tos)");
    if (!S.agreements.hasAgreeButton()) missing.push('the Agree button (button[data-prober="cloud-marketplace-request-product"] or button[aria-label^="Agree to the terms"])');
    if (!missing.length) return null;
    return `the Agreements page rendered (billing-integrated-ai-agreements-body or mp-agreements-tos is present) but ${missing.join(" and ")} was not found within ${secs} s; the console changed the page: see docs/MAINTENANCE.md`;
  }

  /**
   * Why the Agreements page in the tab is not the one for `job`, or null
   * when it is: the URL checks above plus the rendered text naming the
   * job's model. Used by the guard, and by the handler once the Purchase
   * summary has rendered (the text is the SKU rows; before they render
   * the body is the previous route's leftovers or a spinner).
   */
  function agreementsPageMismatch(job) {
    const url = agreementsUrlMismatch(job);
    if (url) return url;
    if (!pageNamesModel(job)) return `the page's visible text (the Purchase summary rows) does not name the job's model "${job.modelName || job.modelSlug}"`;
    return null;
  }

  /**
   * A purchase confirmation that opened after `dialogsBefore` was taken, while
   * a step-by-step panel waited: the job's unverified result with
   * purchaseObserved, or null.
   */
  function observedPurchase(ctx, dialogsBefore, while_) {
    const d = S.agreements.successDialogs().find((x) => !dialogsBefore.has(x.dialog) && D.isVisible(x.dialog));
    if (!d) return null;
    ctx.log(`a purchase confirmation opened while ${while_}: "${d.title}"`);
    return { status: STATUS.UNVERIFIED, message: "unverified: the console reported a purchase while waiting for confirmation; check manually", purchaseObserved: true };
  }

  /**
   * A purchase the console reported (or the user's own Agree) is recorded on
   * the job, so the cross-run guard counts the pair as done (no repeat
   * purchase). Returns `how`.
   */
  async function recordObservedPurchase(ctx, how) {
    if (how.purchaseObserved === true) {
      const rec = await ctx.updateJob({ purchaseObserved: true });
      if (!rec || !rec.ok) ctx.log("could not record the observed purchase on the job (stale run or tab)");
    }
    return how;
  }

  A.handleAgreements = async function (ctx) {
    await ctx.setPhase(PHASE.AGREEMENTS);

    // A second pass over this page for the same job (the loop retried after
    // an error in the wait below) must never click again, whatever the page
    // now shows.
    const before = await ctx.refresh();
    const job = (before.queue && before.queue[ctx.jobIndex]) || ctx.job;
    if (job && (job.agreeClicked || job.purchaseObserved)) {
      return { status: STATUS.UNVERIFIED, message: `${job.agreeClicked ? "Agree was already clicked for this job" : "the console already reported a purchase for this job"}; no confirmation observed; check manually` };
    }

    // Both modes: the page must be the job's own Agreements page before the
    // checkbox is ticked. A dry run on another product's page, or with no
    // product id recorded, is a failure, not a successful dry run. The URL
    // checks run at once; the model name is read from the rendered Purchase
    // summary, so the page is ready only when the terms checkbox, the Agree
    // button and the model name are all present together. A page that
    // rendered its checkbox and button but never names the model is fatal
    // after the full wait.
    const urlMismatch = agreementsUrlMismatch(job);
    if (urlMismatch) throw new D.FatalError(`not the job's Agreements page: ${urlMismatch}`);

    const ready = () => {
      const box = S.agreements.termsCheckbox();
      return box && S.agreements.hasAgreeButton() && pageNamesModel(job) ? box : null;
    };
    let checkbox;
    try {
      checkbox = await D.waitFor(ready, { timeout: T.AGREEMENTS_READY, what: "purchase summary naming the job's model, with the terms checkbox and the Agree button" });
    } catch (err) {
      if (err instanceof D.TimeoutError) {
        if (S.agreements.termsCheckbox() && S.agreements.hasAgreeButton() && !pageNamesModel(job)) {
          throw new D.FatalError(`not the job's Agreements page: ${agreementsPageMismatch(job)}`);
        }
        const missing = agreementsControlsMissing(Math.round(T.AGREEMENTS_READY / 1000));
        if (missing) throw new D.FatalError(missing);
      }
      throw err;
    }
    await ctx.assertMayAct();
    A.assertNoBlocker();
    // The page may have re-rendered during the awaits: the box ticked is the
    // node the hooks lead to now, and it must be the one that was waited for.
    if (S.agreements.termsCheckbox() !== checkbox) {
      throw new D.FatalError("the Agreements page rendered (billing-integrated-ai-agreements-body or mp-agreements-tos is present) but the terms checkbox (mat-checkbox.p6ntest-mp-agreements-body-tos-checkbox or mp-agreements-tos) was not found again before the tick; the console changed the page: see docs/MAINTENANCE.md");
    }
    ctx.step("ticking the terms checkbox");
    ctx.mark("action started: tick the terms checkbox");
    await D.setCheckbox(checkbox, true);
    if (!D.isCheckboxChecked(S.agreements.termsCheckbox())) {
      throw new Error("terms checkbox did not stay checked");
    }
    ctx.mark("action done: terms checkbox ticked and verified");
    const stepByStep = ctx.settings.step_by_step === true;

    // Dry run: the job ends here, the instant the tick is verified. With
    // step-by-step on, the panel says so and waits: "Next job" ends the
    // job (the run goes on), "Stop" ends the job and then the run. There
    // is no Agree to confirm, so nothing on this panel can reach the guard.
    if (ctx.settings.live_mode !== true) {
      if (stepByStep) {
        const fresh = await ctx.refresh();
        const more = (fresh.queue || []).some((j, i) => i > ctx.jobIndex && j.status === STATUS.PENDING);
        await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, K.CONFIRM_STEP.NEXT_JOB);
        // The user may still click the console's own Agree, or the console may
        // report a purchase, while this panel waits: either is a possible
        // purchase, recorded so a later run does not try the pair again.
        const dialogsAtPanel = new Set(S.dialogs.all());
        let userAgreeDry = false;
        const unwatchDry = S.agreements.onAgreeActivation(() => { userAgreeDry = true; });
        let how;
        try {
          how = await A.awaitConfirmation(ctx, K.CONFIRM_STEP.NEXT_JOB, {
            title: "Step-by-step: dry run ends here (Agree not clicked)",
            summary: `${DRY_RUN_MESSAGE}. Next job ends this job as dry-run${more ? " and the run moves to the next job" : " (it is the last job, so the run finishes)"}. Stop ends this job as dry-run and then stops the run.`,
            continueLabel: "Next job", continueAction: "next-job", proceedText: "the job ends dry-run",
            stopEndsJob: true,
            outcome: () => {
              if (userAgreeDry) {
                ctx.log("you clicked the console's own Agree while the dry-run panel waited");
                return { status: STATUS.UNVERIFIED, message: "unverified: you clicked the console's Agree during a dry run; check manually", purchaseObserved: true };
              }
              return observedPurchase(ctx, dialogsAtPanel, "the dry-run panel waited");
            }
          });
        } finally {
          unwatchDry();
        }
        await ctx.setPhase(PHASE.AGREEMENTS);
        if (how && typeof how === "object") return recordObservedPurchase(ctx, how);
        if (how === "stop") return { status: STATUS.DRY_RUN, message: `${DRY_RUN_MESSAGE}; you stopped the run here`, stopAfter: true };
      }
      return { status: STATUS.DRY_RUN, message: DRY_RUN_MESSAGE };
    }

    await ctx.assertMayAct();
    // Every dialog node that exists before the click (the guard refuses
    // while one is visible, so these are hidden or closing ones) is
    // excluded from the result wait below: only a dialog that appeared
    // after the click can be the click's outcome.
    let dialogsBefore = new Set(S.dialogs.all());

    // Step-by-step: wait for Continue before Agree. The user's own Agree
    // activation is observed on the Agree node itself (a trusted click or
    // Enter/Space, capture phase); it is never inferred from a dialog. Once
    // seen, the job records agreeClickedByUser and the outcome is judged by
    // the same dialog wait as the extension's click. A success dialog that
    // opens while nobody activated Agree ends the job unverified without
    // recording a click (nothing is locked for a retry); an error dialog
    // is a dialog like any other (the wait goes on with Continue disabled).
    let byUser = false;
    let userAgree = null; // { at, how } once the user activated the console's Agree
    const unwatch = stepByStep ? S.agreements.onAgreeActivation((how) => { if (!userAgree) userAgree = { at: Date.now(), how }; }) : () => {};
    try {
      if (stepByStep) {
        for (let ask = 0; ; ask++) {
          await ctx.setPhase(PHASE.AWAITING_CONFIRMATION, K.CONFIRM_STEP.AGREE);
          const how = await A.awaitConfirmation(ctx, K.CONFIRM_STEP.AGREE, {
            summary: `FULL RUN: Continue clicks Agree, which accepts the terms and purchases ${job.modelName || job.modelSlug} for ${job.projectId}; the project is billed for its use. Skip ends this job without clicking Agree (nothing is purchased) and the run moves to the next job. Stop ends the run. Click one of them, not the console's Agree as well.`,
            userActed: () => userAgree !== null,
            skipEndsJob: true,
            outcome: () => observedPurchase(ctx, dialogsBefore, "waiting for your Continue and no Agree activation by you was seen")
          });
          await ctx.setPhase(PHASE.AGREEMENTS);
          if (how && typeof how === "object") return recordObservedPurchase(ctx, how);
          if (how === "user") {
            byUser = true;
            break;
          }
          // Skip ends the job without clicking; but when the user's own
          // Agree was seen in the same instant, its outcome is judged
          // instead of the skip (the click happened).
          if (how === "skip") {
            if (userAgree !== null) { byUser = true; break; }
            return { status: STATUS.SKIPPED_BY_USER, message: SKIP_AGREE_MESSAGE };
          }
          await ctx.assertMayAct();
          // The user's own Agree comes first: once it was seen, its outcome
          // is judged, even when a blocker shows (the click happened).
          if (userAgree !== null) { byUser = true; break; }
          try {
            A.assertNoBlocker();
          } catch (err) {
            if (userAgree !== null && err instanceof D.BlockedError) { byUser = true; break; }
            throw err;
          }
          // Dialog nodes that came and went during the wait are not this click's outcome.
          dialogsBefore = new Set(S.dialogs.all());
          ctx.step("clicking Agree");
          ctx.mark("action started: click Agree");
          try {
            // The guard asks `refuse` at every check and right before the
            // click: once the user's own Agree activation was seen, the
            // extension's click is refused (one click total, the user's).
            await A.clickAgreeGuarded(ctx, { refuse: () => (userAgree !== null ? "you activated the console's Agree yourself" : blockerMessage()) });
            ctx.mark("action done: Agree clicked");
            break;
          } catch (err) {
            if (userAgree !== null && err instanceof D.ForbiddenClickError) {
              // Continue and the console's Agree within the same seconds: the
              // user's activation was seen (by the guard's own check, or the
              // guard found the button gone or a dialog opening); that
              // click's outcome is judged, not failed.
              ctx.log(`the guard refused (${err.message}) after you activated the console's Agree yourself; judging that click's outcome`);
              byUser = true;
              break;
            }
            // A blocker on the page ends the job here instead of asking for
            // a Continue the blocker would refuse again.
            const blocked = blockerMessage();
            if (blocked) throw new D.BlockedError(blocked);
            const current = await ctx.refresh();
            const rec = current.queue && current.queue[ctx.jobIndex];
            const recordClean = !(rec && rec.agreeClicked);
            if (err instanceof D.ForbiddenClickError && recordClean && (err.dialogOpen === true || err.recordCleared === true) && ask < 4) {
              // No click was made and nothing is on record: a dialog opened
              // before the click (before the record, or during the record
              // round trip, which the guard undid), or the page changed
              // under the guard during that round trip (the button hidden
              // or disabled by a re-render; the record undone as well). The
              // Continue is spent, ask again.
              A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.AGREE);
              ctx.log(`${err.message}; asking for your confirmation again`);
              continue;
            }
            throw err;
          }
        }
        if (byUser) {
          const rec = await ctx.updateJob({ agreeClicked: true, agreeClickedByUser: true });
          if (!rec || !rec.ok) ctx.log("could not record your Agree activation on the job (stale run or tab)");
          ctx.mark(`Agree activated by you (${userAgree.how}); judging its outcome`);
        }
      } else {
        await ctx.assertMayAct();
        A.assertNoBlocker();
        ctx.step("clicking Agree");
        ctx.mark("action started: click Agree");
        // The guard asks `refuse` at every check and right before the click:
        // a blocker that appears during the record round trip stops it too.
        await A.clickAgreeGuarded(ctx, { refuse: blockerMessage });
        ctx.mark("action done: Agree clicked");
      }
    } finally {
      unwatch();
    }
    const who = byUser ? "Agree clicked by you" : "Agree clicked";

    // After Agree the console opens one of two dialogs 5-7 s later: the
    // "Successfully purchased <model>" confirmation or its refusal, "Action
    // Required: Choose Different Billing Account" (a behavior-failure-dialog,
    // docs/dom-map.md). The job ends the moment either is detected: the
    // success dialog is the authoritative signal (the model page's enabled
    // state can lag it by minutes and is not waited for) and it must name
    // the job's model (a confirmation for another product is logged and
    // ignored); the refusal's text is what the job is reported with so the
    // user sees the console's reason. Only the refusal shape (the component,
    // or the recorded refusal wording: S.agreements.failureDialogs) fails
    // the job. Any other error dialog that opens after the click (a bare
    // "Error dialog" container, never observed on the console) is not taken
    // as the click's outcome, since a transient error next to a purchase
    // that goes through would report the purchase failed: it is logged and
    // the wait goes on for agree_grace_ms (default 15 s), during which the
    // success dialog still wins; if that dialog is still open when the
    // grace ends, the job is unverified with the dialog's text; if it closed
    // by itself and nothing else appeared, the wait runs to confirm_ms and
    // the job is unverified naming the dialog. The wait is bounded by the
    // confirm_ms setting (default 60 s) and only runs its full length when
    // no dialog appears; any error while waiting ends the job as unverified:
    // the click happened.
    const wanted = job.modelName || job.modelSlug;
    const ignored = new Set();
    let generic = null; // { at, detail, dialog }: the first error dialog after the click that is not the console's refusal
    let outcome;
    try {
      outcome = await D.waitFor(() => {
        for (const d of S.agreements.successDialogs()) {
          if (dialogsBefore.has(d.dialog)) continue;
          if (K.mentionsIdentity(d.title, job.modelSlug) || K.mentionsIdentity(d.title, wanted)) return { done: true, title: d.title };
          if (!ignored.has(d.dialog)) {
            ignored.add(d.dialog);
            ctx.log(`ignoring a confirmation dialog that does not name the job's model "${wanted}": "${d.title}"`);
          }
        }
        for (const f of S.agreements.failureDialogs()) {
          if (dialogsBefore.has(f.dialog)) continue;
          const detail = [f.title, f.text].filter(Boolean).join(": ") || "error dialog without text";
          if (f.refusal) return { failure: f, detail };
          if (!generic) {
            generic = { at: Date.now(), detail, dialog: f.dialog };
            ctx.log(`an error dialog that is not the console's refusal opened after Agree: "${detail}"; waiting up to ${T.AGREE_GRACE / 1000} s more for the confirmation before judging it`);
          }
        }
        if (generic && Date.now() - generic.at >= T.AGREE_GRACE && D.isVisible(generic.dialog)) return { generic };
        return null;
      }, { timeout: T.CONFIRM, what: "confirmation or error dialog after Agree", interrupt: false }); // after the click: judged by the outcome dialogs alone, as before 0.8.0
    } catch (err) {
      const why = err instanceof D.TimeoutError ? `no confirmation observed within ${T.CONFIRM / 1000} s` : `error while waiting for the confirmation: ${err.message}`;
      const seen = generic ? `; an error dialog that is not the console's refusal was seen meanwhile: "${generic.detail}"` : "";
      return { status: STATUS.UNVERIFIED, message: `${who} but ${why}${seen}; check manually` };
    }
    if (outcome.failure) {
      ctx.log(`console refused Agree: ${outcome.detail}`);
      return { status: STATUS.FAILED, message: `Agree refused by the console: ${outcome.detail}` };
    }
    if (outcome.generic) {
      ctx.log(`the error dialog is still open ${T.AGREE_GRACE / 1000} s after it appeared and no confirmation followed: "${outcome.generic.detail}"`);
      return { status: STATUS.UNVERIFIED, message: `${who} but the console shows an error dialog that is not its refusal ("${outcome.generic.detail}") and no confirmation appeared within ${T.AGREE_GRACE / 1000} s of it; check manually` };
    }
    if (generic) ctx.log(`the confirmation arrived after the error dialog "${generic.detail}": that dialog was not the click's outcome`);
    ctx.mark(`success dialog detected ("${outcome.title}"); job done`);
    return { status: STATUS.DONE, message: `enabled: ${who} and confirmation observed` };
  };

  /* -------------------------------------------------------- the guard */

  const agreed = new Set(); // "runId|jobIndex" clicked by this content script

  /**
   * The single place that clicks the Agree button. Every condition is
   * re-read from storage and from the page immediately before the click;
   * nothing is trusted from the caller's snapshot. Required, in order:
   *   - a run is in progress, not stopping, and it is the run this job belongs to;
   *   - live mode was on when the run started AND is still on now;
   *   - the job is the run's current job, in the agreements phase, and
   *     Agree has not been clicked for it (storage flag and local memory);
   *   - the tab shows an Anthropic Marketplace agreements page for the
   *     job's project and for the product id recorded on the questionnaire,
   *     and the page names the job's model;
   *   - no console dialog is open;
   *   - with step-by-step on, a trusted Continue for this job's Agree step
   *     was recorded by this content script within CONTINUE_MAX_AGE_MS;
   *   - the terms checkbox is verified checked and the Agree button is
   *     visible, enabled and reads "Agree".
   * The click is recorded on the job before it happens, so a retry can
   * never click twice. Recording is a round trip to the worker; every
   * check is run again after it, immediately before the click, and the
   * button must be the very node that passed the first check.
   *
   * opts.refuse, when given, is asked at every check and once more right
   * before the click; a string it returns is a reason to refuse (the
   * handler passes the user's own Agree activation, so the extension never
   * adds a second click to the user's). Every refusal raised by the second
   * check, after the record and before the click, undoes the record: the
   * click comes after that check, so the guard can prove none was made
   * (the user's activation, a dialog that opened during the round trip, a
   * button hidden or disabled by a re-render, a changed page). The record
   * is cleared in storage and in this tab's memory and the error carries
   * `recordCleared` (true when the worker accepted the undo; false when
   * the run or tab is no longer current, which the log line says). A
   * refusal before the record needs no undo. StoppedError is not a
   * refusal: the run is over and the worker marks the job itself.
   */
  A.clickAgreeGuarded = async function (ctx, opts) {
    const key = `${ctx.runId}|${ctx.jobIndex}`;
    if (agreed.has(key)) throw new D.ForbiddenClickError("Agree was already clicked for this job in this tab");
    const refuse = opts && typeof opts.refuse === "function" ? opts.refuse : () => null;
    const refusal = () => {
      const why = refuse();
      if (!why) return;
      const err = new D.ForbiddenClickError(String(why));
      err.byUser = true;
      throw err;
    };

    /** Every storage and page condition; returns the Agree button node. */
    const verify = async (recorded) => {
      refusal();
      const fresh = await ctx.refresh();
      refusal();
      if (!fresh.running) throw new D.ForbiddenClickError("no run is in progress");
      if (fresh.stopRequested) throw new D.StoppedError();
      if (!fresh.run || !ctx.runId || fresh.run.runId !== ctx.runId) {
        throw new D.StoppedError("the run this job belongs to is no longer the current run");
      }
      if (fresh.run.live !== true) throw new D.ForbiddenClickError("the run was started in dry-run mode");
      if (!fresh.settings || fresh.settings.live_mode !== true) throw new D.ForbiddenClickError("live_mode is not true");
      if (!fresh.current || fresh.current.jobIndex !== ctx.jobIndex) {
        throw new D.ForbiddenClickError("current job in storage does not match this job");
      }
      if (fresh.current.phase !== PHASE.AGREEMENTS) {
        throw new D.ForbiddenClickError(`job phase is "${fresh.current.phase}", not "${PHASE.AGREEMENTS}"`);
      }
      const job = fresh.queue && fresh.queue[ctx.jobIndex];
      if (!job || !job.projectId || !job.modelSlug) throw new D.ForbiddenClickError("job record in storage is incomplete");
      if (!recorded && job.agreeClicked) throw new D.ForbiddenClickError("Agree was already clicked for this job");
      if (recorded && job.agreeClicked !== true) throw new D.ForbiddenClickError("the Agree click is not on record in storage after being recorded");

      // The page must be the one this job is for.
      const mismatch = agreementsPageMismatch(job);
      if (mismatch) throw new D.ForbiddenClickError(mismatch);

      // Step-by-step: the user must have pressed Continue for this very
      // step, with a trusted click or keyboard activation, recently.
      if (fresh.settings.step_by_step === true) {
        const age = A.continueAge(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.AGREE);
        if (age === null) throw new D.ForbiddenClickError("step-by-step is on and no trusted Continue was recorded for this job's Agree step");
        if (age > K.CONTINUE_MAX_AGE_MS) {
          throw new D.ForbiddenClickError(`step-by-step is on and the trusted Continue for Agree is ${Math.round(age / 1000)} s old (limit ${K.CONTINUE_MAX_AGE_MS / 1000} s)`);
        }
      }

      // A click behind an open dialog is one a human could not make, and
      // the dialog would be mistaken for the click's outcome.
      const open = S.dialogs.visible();
      if (open.length) {
        const err = new D.ForbiddenClickError(`a console dialog is open: ${dialogNamed(open[0])}`);
        err.dialogOpen = true;
        throw err;
      }

      const checkbox = S.agreements.termsCheckbox();
      if (!checkbox || !D.isCheckboxChecked(checkbox)) {
        throw new D.ForbiddenClickError("terms checkbox is not verified checked");
      }
      const btn = S.agreements.agreeButton();
      if (!btn || !D.isVisible(btn)) throw new D.ForbiddenClickError("Agree button not visible");
      if (D.isDisabled(btn)) throw new D.ForbiddenClickError("Agree button is disabled");
      if (!/agree/i.test(btn.textContent || "")) {
        throw new D.ForbiddenClickError('agreements.agreeButton() returned an element whose text lacks "agree"');
      }
      return btn;
    };

    const btn = await verify(false);

    // Record first, click second: a click that is not on record cannot happen.
    agreed.add(key);
    const rec = await ctx.updateJob({ agreeClicked: true });
    if (!rec || !rec.ok) throw new D.ForbiddenClickError("could not record the Agree click on the job (stale run or tab)");

    // The record was a round trip; the run may have been stopped or
    // replaced and the SPA may have re-rendered the route for another
    // product meanwhile. Check everything again and require the same node.
    let again;
    try {
      again = await verify(true);
      refusal();
    } catch (err) {
      if (err instanceof D.ForbiddenClickError) {
        // No click was made on this path (the click comes after this
        // check): undo the record so the job is not locked as clicked (the
        // handler judges the user's click, or asks again).
        agreed.delete(key);
        const undo = await ctx.updateJob({ agreeClicked: false });
        err.recordCleared = !!(undo && undo.ok);
        ctx.log(`${err.message}; the Agree click record was ${err.recordCleared ? "cleared: no click was made" : "NOT cleared (stale run or tab); no click was made"}`);
      }
      throw err;
    }
    if (again !== btn || !btn.isConnected) {
      throw new D.ForbiddenClickError("Agree button changed between the check and the click");
    }
    ctx.log("LIVE: clicking Agree");
    D.unguardedClick(btn);
    // The trusted Continue served its one click.
    A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.AGREE);
  };

  /* -------------------------------------------------------- the Enable guard */

  /**
   * The single place that clicks the model page's Enable button. In some
   * projects that click enables the model at once, with no questionnaire
   * and no Agreements page (docs/scoping/05-enable-without-form.md), so it
   * is guarded like Agree. Every condition is re-read from storage and from
   * the page immediately before the click. Required, in order:
   *   - a run is in progress, not stopping, and it is the run this job belongs to;
   *   - live mode was on when the run started AND is still on now (a dry
   *     run never clicks Enable);
   *   - the job is the run's current job, in the model_enable phase, and
   *     Enable has not been clicked for it (storage flag and local memory);
   *   - the tab shows the model page of the job's model in the job's project;
   *   - no console dialog is open and no blocker shows;
   *   - with step-by-step on, a trusted Continue for this job's Enable step
   *     was recorded within CONTINUE_MAX_AGE_MS;
   *   - the button is S.model.enableButton(): visible, enabled, its trimmed
   *     text exactly "Enable", outside any dialog.
   * The click is recorded on the job (enableClicked) before it happens; a
   * page handler that finds it on record never clicks again. Recording is
   * a round trip to the worker; every check is run again after it and the
   * button must be the very node that passed the first check. A refusal
   * raised by that second check, a changed node or a Stop during the round
   * trip undoes the record (err.recordCleared). opts.refuse works as in
   * clickAgreeGuarded.
   */
  A.clickEnableGuarded = async function (ctx, opts) {
    const key = `${ctx.runId}|${ctx.jobIndex}`;
    if (enableClicks.has(key)) throw new D.ForbiddenClickError("Enable was already clicked for this job in this tab");
    const refuse = opts && typeof opts.refuse === "function" ? opts.refuse : () => null;
    const refusal = () => {
      const why = refuse();
      if (!why) return;
      const err = new D.ForbiddenClickError(String(why));
      err.byUser = true;
      throw err;
    };

    /** Every storage and page condition; returns the Enable button node. */
    const verify = async (recorded) => {
      refusal();
      const fresh = await ctx.refresh();
      refusal();
      if (!fresh.running) throw new D.ForbiddenClickError("no run is in progress");
      if (fresh.stopRequested) throw new D.StoppedError();
      if (!fresh.run || !ctx.runId || fresh.run.runId !== ctx.runId) {
        throw new D.StoppedError("the run this job belongs to is no longer the current run");
      }
      if (fresh.run.live !== true) throw new D.ForbiddenClickError("the run was started in dry-run mode: a dry run never clicks the model page's Enable");
      if (!fresh.settings || fresh.settings.live_mode !== true) throw new D.ForbiddenClickError("live_mode is not true");
      if (!fresh.current || fresh.current.jobIndex !== ctx.jobIndex) {
        throw new D.ForbiddenClickError("current job in storage does not match this job");
      }
      if (fresh.current.phase !== PHASE.MODEL_ENABLE) {
        throw new D.ForbiddenClickError(`job phase is "${fresh.current.phase}", not "${PHASE.MODEL_ENABLE}"`);
      }
      const job = fresh.queue && fresh.queue[ctx.jobIndex];
      if (!job || !job.projectId || !job.modelSlug) throw new D.ForbiddenClickError("job record in storage is incomplete");
      if (!recorded && job.enableClicked) throw new D.ForbiddenClickError("Enable was already clicked for this job");
      if (recorded && job.enableClicked !== true) throw new D.ForbiddenClickError("the Enable click is not on record in storage after being recorded");

      if (S.detectPage() !== PAGE.MODEL) throw new D.ForbiddenClickError("the tab no longer shows a model page");
      const slug = S.urlModelSlug();
      if (slug !== job.modelSlug) throw new D.ForbiddenClickError(`page model "${slug || "none"}" is not the job's model "${job.modelSlug}"`);
      const project = S.urlProject();
      if (project !== job.projectId) throw new D.ForbiddenClickError(`page project "${project || "none"}" is not the job's project "${job.projectId}"`);

      if (fresh.settings.step_by_step === true) {
        const age = A.continueAge(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.ENABLE);
        if (age === null) throw new D.ForbiddenClickError("step-by-step is on and no trusted Continue was recorded for this job's Enable step");
        if (age > K.CONTINUE_MAX_AGE_MS) {
          throw new D.ForbiddenClickError(`step-by-step is on and the trusted Continue for Enable is ${Math.round(age / 1000)} s old (limit ${K.CONTINUE_MAX_AGE_MS / 1000} s)`);
        }
      }

      const open = S.dialogs.visible();
      if (open.length) {
        const err = new D.ForbiddenClickError(`a console dialog is open: ${dialogNamed(open[0])}`);
        err.dialogOpen = true;
        throw err;
      }
      const blocked = A.blockerResult();
      if (blocked) throw new D.ForbiddenClickError(blocked.message);

      const btn = S.model.enableButton();
      if (!btn || !D.isVisible(btn)) throw new D.ForbiddenClickError("Enable button not visible");
      if (D.isDisabled(btn)) throw new D.ForbiddenClickError("Enable button is disabled");
      if (D.text(btn) !== "Enable") throw new D.ForbiddenClickError('model.enableButton() returned an element whose text is not exactly "Enable"');
      return btn;
    };

    const btn = await verify(false);

    // Record first, click second: a click that is not on record cannot happen.
    enableClicks.add(key);
    const rec = await ctx.updateJob({ enableClicked: true });
    if (!rec || !rec.ok) throw new D.ForbiddenClickError("could not record the Enable click on the job (stale run or tab)");

    // Every refusal from here to the click undoes the record, a Stop or a
    // replaced run included (unlike the Agree guard): an Enable click on
    // record whose outcome is pending counts as a possible purchase in the
    // worker, and the guard can prove that none was made.
    try {
      const again = await verify(true);
      refusal();
      if (again !== btn || !btn.isConnected) {
        throw new D.ForbiddenClickError("Enable button changed between the check and the click");
      }
    } catch (err) {
      if (err instanceof D.ForbiddenClickError || err instanceof D.StoppedError) {
        enableClicks.delete(key);
        const undo = await ctx.updateJob({ enableClicked: false });
        err.recordCleared = !!(undo && undo.ok);
        ctx.log(`${err.message}; the Enable click record was ${err.recordCleared ? "cleared: no click was made" : "NOT cleared (stale run or tab); no click was made"}`);
      }
      throw err;
    }
    ctx.log("LIVE: clicking Enable (in some projects this enables the model at once)");
    D.enableClick(btn);
    A.clearContinue(ctx.runId, ctx.jobIndex, K.CONFIRM_STEP.ENABLE);
  };

  globalThis.MGC_ACTIONS = A;
})();
