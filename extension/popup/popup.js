/* Popup: build a run, start/stop it, and show results from storage. The same
 * page runs inside the action popup and, through "Open in a tab", in a
 * normal tab: both read the same chrome.storage.local and talk to the same
 * service worker; only the layout class on <html> differs. The header's
 * MODE banner and the step-by-step button toggle their settings in place. */
(function () {
  const K = globalThis.MGC;
  const { KEYS, MSG, STATUS, PHASE } = K;
  const $ = (id) => document.getElementById(id);
  /** Add a listener to the element with `id`; a missing element is warned about, never thrown on. */
  function on(id, event, fn) {
    const el = $(id);
    if (!el) { try { console.warn(`[MG Clicker] popup: no element #${id} to wire ${event} to`); } catch (e) { /* ignore */ } return; }
    el.addEventListener(event, fn);
  }
  /** Set a property on an optional element; a missing one is skipped so a render never aborts on it. */
  function setIf(id, fn) {
    const el = $(id);
    if (el) fn(el);
    return el;
  }

  function send(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (reply) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
        else resolve(reply);
      });
    });
  }

  /* ---------------------------------------------------------- popup or tab */

  function setLayout(mode) {
    document.documentElement.classList.remove("popup", "tab");
    document.documentElement.classList.add(mode);
  }

  /** The page is "in a tab" when it was opened with ?tab=1 (the header link). */
  function detectLayout() {
    setLayout(new URLSearchParams(location.search).has("tab") ? "tab" : "popup");
  }

  function openInTab(e) {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL("popup/popup.html?tab=1") });
    window.close();
  }

  /** The Runs page (every run's full log) in a normal tab; the popup itself stays as it is. */
  function openRuns(e) {
    e.preventDefault();
    chrome.tabs.create({ url: chrome.runtime.getURL("runs/runs.html") });
  }

  /* ---------------------------------------------------------- header toggles */

  /**
   * The MODE banner and the step-by-step button toggle their settings in
   * place through MGC.saveSettings, the same path the options page's Save
   * uses; while a run is active the worker's lock refuses the change and
   * the reason is shown. Switching to FULL RUN asks once; starting a full
   * run asks again.
   */
  async function toggleMode() {
    showError("");
    const o = await chrome.storage.local.get(KEYS.SETTINGS);
    const live = Object.assign({}, K.DEFAULT_SETTINGS, o[KEYS.SETTINGS] || {}).live_mode === true;
    if (!live) {
      const ok = confirm(`Switch to FULL RUN? In a full run the extension clicks Enable and Agree and makes Marketplace purchases that bill the project. ${K.ENABLE_COMMITS_NOTE} Starting a full run asks once more.`);
      if (!ok) return;
    }
    const r = await K.saveSettings(chrome.storage.local, { live_mode: !live });
    if (!r.ok) showError(r.error);
    render();
  }

  async function toggleStepByStep() {
    showError("");
    const o = await chrome.storage.local.get(KEYS.SETTINGS);
    const on = Object.assign({}, K.DEFAULT_SETTINGS, o[KEYS.SETTINGS] || {}).step_by_step === true;
    const r = await K.saveSettings(chrome.storage.local, { step_by_step: !on });
    if (!r.ok) showError(r.error);
    render();
  }

  function renderStepToggle(on, running, offName) {
    const btn = $("step-toggle");
    if (!btn) return;
    // A switch: on (aria-checked true, knob right) is fast mode, i.e.
    // step-by-step off; off is slow mode (step_by_step true).
    btn.setAttribute("aria-checked", on ? "false" : "true");
    btn.classList.toggle("locked", running);
    setIf("step-toggle-label", (el) => { el.textContent = on ? "slow mode" : offName; });
    // One icon at a time: the snail for slow mode, the warning sign for
    // step-by-step off ("fast mode", or "kubardy mode" with the options
    // page's inside joke box ticked; the icon is the same either way). The
    // hidden attribute does not apply to inline SVG (it is an HTML
    // attribute), so the display style is set directly.
    setIf("icon-snail", (el) => { el.style.display = on ? "" : "none"; });
    setIf("icon-warning", (el) => { el.style.display = on ? "none" : ""; });
    const lock = running ? " A run is in progress: stop it before changing this." : "";
    btn.title = on
      ? `slow mode: step-by-step confirmation is on. The extension fills each page and waits for your Continue before Next and, in a full run, before Enable and before Agree. Click for ${offName} (no pauses).${lock}`
      : `${offName}: step-by-step confirmation is off. The extension runs each job through without pausing: no Continue before Next, and in a full run no Continue before Enable or Agree. Click for slow mode (a Continue before Next, Enable and Agree).${lock}`;
  }

  /* ---------------------------------------------------------- models.json */

  /**
   * models.json is an array of { slug, name, launchStage?, releaseDate?,
   * apiOrder?, requiresManualConsent?, deprecated? } (the worker reads slug
   * and name for the job names). An entry without a valid slug is dropped,
   * a missing name falls back to the slug. releaseDate is kept only as a
   * strict YYYY-MM-DD (else ""), apiOrder only as a positive integer (else
   * null), the two flags only when exactly true. Unknown fields are ignored.
   */
  function parseModelsFile(data) {
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => item && typeof item === "object" && typeof item.slug === "string" && K.isValidModelSlug(item.slug))
      .map((item) => ({
        slug: item.slug,
        name: item.name || item.slug,
        launchStage: item.launchStage || "",
        releaseDate: K.parseReleaseDate(item.releaseDate) || "",
        apiOrder: Number.isInteger(item.apiOrder) && item.apiOrder > 0 ? item.apiOrder : null,
        requiresManualConsent: item.requiresManualConsent === true,
        deprecated: item.deprecated === true
      }));
  }

  // The parsed list in recency order (newest first), as rendered. The latest
  // link computes its set from it.
  let currentModels = [];

  /** Read and parse models.json, sorted newest first. The file order is not load-bearing. */
  async function loadModels() {
    try {
      const res = await fetch(chrome.runtime.getURL("models.json"));
      currentModels = K.sortModelsByRecency(parseModelsFile(await res.json()));
    } catch (err) {
      showError(`could not read models.json: ${err.message}`);
      currentModels = [];
    }
    return currentModels;
  }

  /**
   * The model checklist. No model is ticked until the user ticks one (a
   * first-use popup must not offer every model of the list to a Start):
   * `selected` is the last selection, kept in popup_state with the
   * project IDs and the extra slugs and restored on every open.
   */
  function renderModels(models, selected) {
    const box = $("models");
    box.textContent = "";
    for (const m of models) {
      const label = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = m.slug;
      cb.checked = Array.isArray(selected) && selected.includes(m.slug);
      cb.addEventListener("change", () => { showModelsNote(""); savePopupState(); });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(" " + m.name));
      // The stage span: "(deprecated)" for a deprecated entry, "(GA · manual
      // step)" for one whose model page needs a manual consent step (the
      // runner fails such a job cleanly), else the launch stage as it is. A
      // flagged entry with another launch stage reads "(<launchStage> ·
      // manual step)", and one without a stage "(manual step)".
      const stage = m.deprecated ? "deprecated" : [m.launchStage, m.requiresManualConsent ? "manual step" : ""].filter(Boolean).join(" · ");
      if (stage) {
        const s = document.createElement("span");
        s.className = "stage";
        s.textContent = ` (${stage})`;
        label.appendChild(s);
      }
      // The release date lives in the tooltip only (the rows are nowrap with
      // an ellipsis). The ellipsis also cuts the stage span in the four-column
      // layout, so a flag ("manual step", "deprecated") is repeated there.
      const flag = m.deprecated ? "deprecated" : (m.requiresManualConsent ? "manual step" : "");
      label.title = [m.slug, m.releaseDate ? `released ${m.releaseDate}` : "", flag].filter(Boolean).join(" · ");
      box.appendChild(label);
    }
    if (!models.length) box.textContent = "models.json is empty or unreadable; use the extra slugs field.";
  }

  /** The pair count line under the checklist: "P project(s) × M model(s) = K pair(s)" while both counts are above 0, else empty. */
  function renderPairs() {
    const el = $("pairs");
    if (!el) return;
    const p = projectIds().length;
    const m = selectedModels().length;
    el.textContent = p > 0 && m > 0 ? `${p} project(s) × ${m} model(s) = ${p * m} pair(s)` : "";
  }

  /** The note under the checklist that the latest link writes. An empty text hides it. The tooltip repeats a note cut by the ellipsis. */
  function showModelsNote(text) {
    const el = $("models-note");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
    el.title = text || "";
  }

  /** Names joined with " and ": "A", "A and B", "A and B and C". */
  function joinNames(names) {
    return names.join(" and ");
  }

  /**
   * The latest link: untick everything, tick the newest GA model of each
   * line (K.latestModelSlugs over the rendered list) and say what was left
   * out. The stored selection stays a list of concrete slugs, so a later
   * run uses exactly what the user saw. #extra-models is never touched.
   */
  function selectLatest(e) {
    e.preventDefault();
    const latest = K.latestModelSlugs(currentModels);
    modelBoxes().forEach((cb) => { cb.checked = latest.ticked.includes(cb.value); });
    showModelsNote(latestNote(latest));
    savePopupState();
  }

  /**
   * Trimmed, non-empty, deduplicated case-insensitively with the first
   * spelling kept: the same rule the worker applies (uniqueTrimmed in
   * service-worker.js), so the pair count and the confirm match what runs.
   */
  function uniqueTrimmed(list) {
    const seen = new Set();
    const out = [];
    for (const x of list.map((s) => String(s).trim()).filter(Boolean)) {
      const k = x.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(x);
    }
    return out;
  }

  /** The note the latest link writes for a latest set computed over the rendered list (the deep link "models=latest" writes the same). */
  function latestNote(latest) {
    if (!latest.ticked.length && !latest.leftOut.length && !currentModels.some((m) => m.releaseDate)) {
      return "latest: nothing ticked, no model carries a release date";
    }
    let note = `latest: ${latest.ticked.length} ticked`;
    if (latest.leftOut.length) {
      // One left-out line reads as the design says. Two or more take the plural verb.
      const names = latest.leftOut.map((m) => m.name);
      note += names.length === 1
        ? `, ${names[0]} left out, needs a manual step on its model page`
        : `, ${joinNames(names)} left out, need a manual step on their model pages`;
    }
    return note;
  }

  /** The checklist's checkboxes. */
  function modelBoxes() {
    return Array.from(document.querySelectorAll("#models input"));
  }

  function selectedModels() {
    const ticked = Array.from(document.querySelectorAll("#models input:checked")).map((cb) => cb.value);
    const extra = ($("extra-models") ? $("extra-models").value : "").split(/[\s,]+/);
    return uniqueTrimmed([...ticked, ...extra]);
  }

  function projectIds() {
    return uniqueTrimmed(($("projects") ? $("projects").value : "").split(/\r?\n/));
  }

  /* ---------------------------------------------------------- state */

  // The version of the extension this popup_state was last saved by; a first
  // load after an upgrade (the stored marker differs from the manifest) resets
  // the model selection to none once (see init).
  let manifestVersion = null;

  function savePopupState() {
    chrome.storage.local.set({
      [KEYS.POPUP_STATE]: {
        projects: $("projects") ? $("projects").value : "",
        models: Array.from(document.querySelectorAll("#models input:checked")).map((cb) => cb.value),
        extra: $("extra-models") ? $("extra-models").value : "",
        version: manifestVersion
      }
    });
    renderPairs();
  }

  function showError(text) {
    const el = $("error");
    if (!el) { if (text) { try { console.warn("[MG Clicker] popup:", text); } catch (e) { /* ignore */ } } return; }
    el.hidden = !text;
    el.textContent = text || "";
  }

  /** " in 12:40": a finished run's total time (start to end), or "" when either is not on record. */
  function totalTimeText(run) {
    return run && typeof run.startedAt === "number" && typeof run.finishedAt === "number" ? ` in ${K.formatDuration(run.finishedAt - run.startedAt)}` : "";
  }

  /*
   * The progress line under the status: a thin bar and "N/T jobs · P % ·
   * elapsed mm:ss · ~mm:ss left" (MGC.runProgress / progressText). Shown
   * while a run is active and while a finished run's summary is shown;
   * hidden otherwise. While a run is active a one-second interval
   * recomputes this line alone from the last rendered state (render()
   * itself runs on every storage change); the interval is cleared when the
   * run ends.
   */
  let lastProgress = null; // { o, running, paused } of the last render
  let progressTimer = null;

  function renderProgress() {
    const box = $("progress");
    if (!box || !lastProgress) return;
    const { o, running, paused } = lastProgress;
    const run = o[KEYS.RUN];
    const shown = !!run && (running || K.summaryPending(o[KEYS.SUMMARY_ACK], run));
    box.hidden = !shown;
    const fill = box.querySelector(".fill");
    const text = box.querySelector(".text");
    if (!shown) {
      if (fill) fill.style.width = "0%";
      if (text) text.textContent = "";
      return;
    }
    const p = K.runProgress(o[KEYS.QUEUE] || [], run, Date.now(), paused);
    if (fill) fill.style.width = `${p.percent}%`;
    if (text) text.textContent = K.progressText(p);
  }

  function updateProgress(o, running, paused) {
    lastProgress = { o, running, paused };
    renderProgress();
    if (running && !progressTimer) progressTimer = setInterval(renderProgress, 1000);
    else if (!running && progressTimer) { clearInterval(progressTimer); progressTimer = null; }
  }

  /**
   * The end-of-run summary block above the results: shown while the
   * finished run's summary is unacknowledged (the same record the worker
   * tab's badge shows), with its own OK that acknowledges it through the
   * worker. Hidden while a run is active or once acknowledged.
   */
  function renderSummary(o, running) {
    const box = $("summary");
    if (!box) return;
    const run = o[KEYS.RUN];
    const pending = !running && K.summaryPending(o[KEYS.SUMMARY_ACK], run);
    box.hidden = !pending;
    box.textContent = "";
    if (!pending) return;
    const s = K.runSummary(o[KEYS.QUEUE] || []);
    const add = (cls, textContent) => { const d = document.createElement("div"); d.className = cls; d.textContent = textContent; box.appendChild(d); return d; };
    add("title", `Run ${run.reason || "finished"}: ${s.total} job(s)${totalTimeText(run)}${run.checkOnly === true ? " [DRY RUN · CHECK ONLY]" : ""}`);
    add("counts", K.summaryCountsText(s.counts));
    for (const l of s.lines) add("line", l.text);
    if (s.more > 0) add("more", `and ${s.more} more`);
    const ok = document.createElement("button");
    ok.type = "button";
    ok.id = "summary-ok";
    ok.textContent = "OK";
    ok.addEventListener("click", async () => {
      ok.disabled = true;
      const r = await send({ type: MSG.SUMMARY_ACK, runId: run.runId });
      if (!r || !r.ok) showError((r && r.error) || "could not acknowledge the summary");
      render();
    });
    box.appendChild(ok);
  }

  /* ---------------------------------------------------------- deep links */

  /*
   * A deep link (extension/README.md, "Open the popup from a link") fills the project IDs and
   * the models after a confirm. It runs only when the page is a tab:
   * popup.html?tab=1&v=1&projects=p-a,p-b&models=latest, from the address
   * bar or a bookmark; the query string is the link. The path:
   * parseDeepLink (constants.js) over the text, a confirm() built from
   * the validated values, and on OK the textarea, the checklist and the
   * extra-slugs field, saved as a manual edit is,
   * with a banner that names what came from the link. Nothing here sends a
   * message, starts a run or touches a setting, the mode, step-by-step,
   * the include-done box or the timing. Every text reaches the page
   * through textContent, and nothing from the link is used as a URL, an
   * attribute, a selector, a storage key or a pattern.
   */

  /** The link text of this page, or null when the page carries no link. */
  function pendingLinkText() {
    const search = location.search;
    const pairs = search.startsWith("?") && search.length > 1 ? search.slice(1).split("&") : [];
    const rawKey = (pair) => pair.slice(0, pair.indexOf("=") < 0 ? pair.length : pair.indexOf("="));
    const rest = pairs.filter((p) => rawKey(p) !== "tab");
    // The query string itself, without the tab marker. The link
    // leaves the URL before it is judged, so a reload or a session restore
    // of this tab shows the form as it is (with the edits made since)
    // instead of asking again, for a refused link as for an accepted one;
    // a bookmark or a link pasted again opens fresh. "?tab=1" stays: it
    // is what gives this page the tab layout.
    if (!rest.length) return null;
    try { history.replaceState(null, "", location.pathname + "?tab=1"); } catch (e) { /* ignore */ }
    return rest.join("&");
  }

  // The confirm() text is K.linkConfirmText (constants.js): pure, budgeted
  // to the rows Chromium's dialog shows, the counts and the slugs first,
  // then the sentence that nothing starts, then the first ids.

  /** The banner text: the same facts, in one line. */
  function linkBannerText(parsed, resolved) {
    const parts = [`Filled from a link: ${parsed.projects.length} project(s): ${parsed.projects.join(", ")}`];
    if (parsed.latest) parts.push(resolved.ticked.length ? `models (latest on this machine): ${resolved.ticked.join(", ")}` : "no models ticked (latest resolves to nothing here: no model carries a release date)");
    else if (resolved.ticked.length) parts.push(`models: ${resolved.ticked.join(", ")}`);
    else if (!resolved.extra.length) parts.push("no models ticked");
    if (resolved.extra.length) parts.push(`extra slugs (not in the model list): ${resolved.extra.join(", ")}`);
    return parts.join("; ") + ". Nothing starts until you press Start.";
  }

  function showLinkBanner(text) {
    setIf("link-banner", (el) => { el.hidden = !text; });
    setIf("link-text", (el) => { el.textContent = text || ""; });
  }

  /** Clear: empty the three inputs the link filled, hide the banner, save the empty state. The settings are not touched. */
  function clearLinkFill() {
    setIf("projects", (el) => { el.value = ""; });
    modelBoxes().forEach((cb) => { cb.checked = false; });
    setIf("extra-models", (el) => { el.value = ""; });
    showModelsNote("");
    showLinkBanner("");
    savePopupState();
  }

  /**
   * The link path, at init after the state is restored: read the link,
   * parse it, ask, fill. Only in the tab layout (the action popup has no
   * query string). A refusal is one error line; Cancel changes nothing.
   */
  async function applyDeepLink() {
    if (!document.documentElement.classList.contains("tab")) return;
    const text = pendingLinkText();
    if (text === null) return;
    // A link during a run is dropped.
    const state = await chrome.storage.local.get(KEYS.RUNNING);
    if (state[KEYS.RUNNING] === true) { showError("link refused: a run is active; the link is dropped"); return; }
    const parsed = K.parseDeepLink(text, currentModels);
    if (!parsed.ok) { showError(`link refused: ${parsed.error}`); return; }
    // "latest" is resolved over the rendered list, so the confirm and the
    // banner name concrete slugs and the stored selection holds them.
    const latest = parsed.latest ? K.latestModelSlugs(currentModels) : null;
    const resolved = { ticked: latest ? latest.ticked : parsed.models, extra: parsed.dropped };
    if (!confirm(K.linkConfirmText(parsed, resolved))) return;
    setIf("projects", (el) => { el.value = parsed.projects.join("\n"); });
    modelBoxes().forEach((cb) => { cb.checked = resolved.ticked.includes(cb.value); });
    setIf("extra-models", (el) => { el.value = resolved.extra.join(", "); });
    showModelsNote(latest ? latestNote(latest) : "");
    showLinkBanner(linkBannerText(parsed, resolved));
    showError("");
    savePopupState();
  }

  function fmtTime(t) {
    return t ? new Date(t).toLocaleTimeString() : "";
  }

  function labels(keys) {
    return keys.map((k) => K.SETTINGS_LABELS[k] || k).join(", ");
  }

  let lastRunning = null; // the log opens itself when a run becomes active

  async function render() {
    const o = await chrome.storage.local.get([KEYS.SETTINGS, KEYS.QUEUE, KEYS.CURRENT, KEYS.RUNNING, KEYS.RUN, KEYS.LOG, KEYS.STOP_REQUESTED, KEYS.SUMMARY_ACK, KEYS.PAUSED]);
    const settings = Object.assign({}, K.DEFAULT_SETTINGS, o[KEYS.SETTINGS] || {});
    const running = o[KEYS.RUNNING] === true;
    // While a run is active the banner shows the mode the run was started
    // with; the setting cannot change under a run, but the snapshot is the
    // authoritative value.
    const live = running && o[KEYS.RUN] ? o[KEYS.RUN].live === true && settings.live_mode === true : settings.live_mode === true;
    const lock = running ? " A run is in progress: stop it before changing the mode." : "";
    setIf("mode", (mode) => {
      // The switch's track comes first; only the text node after it changes,
      // so textContent stays exactly "MODE: DRY RUN" / "MODE: FULL RUN".
      const text = live ? "MODE: FULL RUN" : "MODE: DRY RUN";
      const label = mode.lastChild && mode.lastChild.nodeType === 3 ? mode.lastChild : mode.appendChild(document.createTextNode(""));
      label.nodeValue = text;
      mode.className = "mode " + (live ? "live" : "dry") + (running ? " locked" : "");
      mode.setAttribute("aria-checked", live ? "true" : "false");
      mode.title = live
        ? `Full run: the extension clicks Enable and Agree and makes purchases that bill the project. ${K.ENABLE_COMMITS_NOTE} Click to switch to DRY RUN.${lock}`
        : `Dry run: opens each model page and stops before Enable; never clicks the model's Enable or Agree. Click to switch to FULL RUN (asks for confirmation).${lock}`;
    });
    renderStepToggle(settings.step_by_step === true, running, K.stepOffName(settings));

    const queue = o[KEYS.QUEUE] || [];
    const current = o[KEYS.CURRENT];

    // Required settings that are still empty: a red notice naming them, and
    // Start is disabled with that reason. The Options button in the header
    // is the way to the options page.
    const missing = K.missingSettings(settings);
    setIf("missing", (missingBox) => {
      missingBox.hidden = missing.length === 0;
      missingBox.textContent = missing.length ? `Missing options: ${labels(missing)}. Fill them in on the Options page.` : "";
    });
    setIf("start", (start) => {
      start.disabled = running || missing.length > 0;
      start.title = running ? "a run is in progress" : (missing.length ? `fill these options first: ${labels(missing)}` : "");
    });
    setIf("stop", (stop) => { stop.disabled = !running; });
    // Pause sits next to Stop while a run is active and reads Resume while
    // the run is paused (KEYS.PAUSED). It never touches the mode.
    const paused = running && o[KEYS.PAUSED] === true;
    setIf("pause", (btn) => {
      btn.hidden = !running;
      btn.disabled = !running || o[KEYS.STOP_REQUESTED] === true;
      btn.textContent = paused ? "Resume" : "Pause";
      btn.setAttribute("aria-pressed", paused ? "true" : "false");
      btn.title = paused
        ? "Resume the run: the next job starts"
        : "Pause the run at the next job boundary: the job in progress finishes, the next one does not start until Resume";
    });

    let status;
    let step = "";
    const jobBusy = running && current && queue[current.jobIndex] && current.phase !== PHASE.FINISHED;
    if (paused && !jobBusy) {
      const next = queue.findIndex((j) => j.status === STATUS.PENDING);
      status = `PAUSED${next >= 0 ? ` before job ${next + 1}/${queue.length}: ${queue[next].projectId} / ${queue[next].modelSlug}` : ""}; Resume continues, Stop ends the run`;
    } else if (running && current && queue[current.jobIndex]) {
      const j = queue[current.jobIndex];
      if (current.phase === PHASE.AWAITING_CONFIRMATION) {
        const which = K.CONFIRM_STEP_LABEL[current.awaiting || j.awaiting] || current.awaiting || j.awaiting || "?";
        status = `waiting for your confirmation on ${j.projectId}/${j.modelSlug}: ${which} (job ${current.jobIndex + 1}/${queue.length})`;
      } else {
        status = `running job ${current.jobIndex + 1}/${queue.length}: ${j.projectId} / ${j.modelSlug} [${current.phase}]`;
      }
      if (o[KEYS.STOP_REQUESTED]) status += " (stopping)";
      else if (paused) status += " (PAUSED after this job)";
      // The worker tab's badge step line, mirrored through the job record.
      step = j.step ? `step: ${j.step}` : "";
    } else if (running) {
      status = "running, preparing next job";
    } else if (o[KEYS.RUN] && o[KEYS.RUN].finishedAt) {
      status = `idle; last run ${o[KEYS.RUN].reason} at ${fmtTime(o[KEYS.RUN].finishedAt)}`;
    } else {
      status = "idle";
    }
    // A check-only run (the run snapshot's checkOnly, a dry run) says so next to its mode.
    if (running && o[KEYS.RUN] && o[KEYS.RUN].checkOnly === true) status = `[DRY RUN · CHECK ONLY] ${status}`;
    const counts = {};
    for (const j of queue) counts[j.status] = (counts[j.status] || 0) + 1;
    const summary = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ");
    setIf("status", (el) => { el.textContent = summary ? `${status} | ${summary}` : status; });
    setIf("step", (el) => { el.hidden = !step; el.textContent = step; });
    updateProgress(o, running, paused);
    renderSummary(o, running);

    const results = $("results");
    const tbody = results ? results.querySelector("tbody") : null;
    if (tbody) tbody.textContent = "";
    if (tbody) queue.forEach((j) => {
      const tr = document.createElement("tr");
      tr.className = j.status;
      for (const [cls, val] of [["", j.projectId], ["", j.modelSlug], ["st", j.status], ["msg", j.message || (j.status === STATUS.RUNNING ? j.phase || "" : "")]]) {
        const td = document.createElement("td");
        td.className = cls;
        td.textContent = val || "";
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });

    const log = o[KEYS.LOG] || [];
    setIf("log", (el) => { el.textContent = log.slice(-50).map((l) => `${fmtTime(l.t)} [${l.level}] ${l.src}: ${l.msg}`).join("\n"); });
    // The log opens when a run is active (at load, or the moment one starts);
    // the user may fold it again, which is kept until the next run starts.
    if (running && lastRunning !== true) setIf("log-details", (el) => { el.open = true; });
    lastRunning = running;
  }

  /* ---------------------------------------------------------- wiring */

  async function init() {
    detectLayout();
    manifestVersion = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || null;
    const o = await chrome.storage.local.get(KEYS.POPUP_STATE);
    const ps = o[KEYS.POPUP_STATE] || {};
    // First load of a new version: reset the model selection to none, once, so
    // an upgrade (0.4.0 ticked every model by default) does not carry a full
    // selection into a Start. A later load keeps whatever the user picked.
    const freshVersion = ps.version !== manifestVersion;
    setIf("projects", (el) => { el.value = ps.projects || ""; });
    setIf("extra-models", (el) => { el.value = ps.extra || ""; });
    // The "Include pairs already done or skipped in earlier runs" box is a per-run
    // choice, not a saved setting: it starts unchecked on every popup open
    // (a stored legacy includeDone is ignored) and every Start click spends
    // it, so one tick cannot silently disable the cross-run guard for a
    // later run.
    setIf("include-done", (el) => { el.checked = false; });
    // The "Check only" box is a per-run choice the same way: unchecked on
    // every open, spent by every Start click, never stored.
    setIf("check-only", (el) => { el.checked = false; });
    const models = await loadModels();
    if ($("models")) renderModels(models, freshVersion ? null : (Array.isArray(ps.models) ? ps.models : null));
    // Record the version marker (and the reset selection) so the reset happens
    // only once per upgrade.
    if (freshVersion) savePopupState();
    renderPairs();

    // Every listener goes through on(): a missing element is warned about
    // in the console and skipped, so the rest of the page still works.
    on("projects", "input", savePopupState);
    on("extra-models", "input", savePopupState);
    on("models-all", "click", (e) => { e.preventDefault(); modelBoxes().forEach((cb) => { cb.checked = true; }); showModelsNote(""); savePopupState(); });
    on("models-none", "click", (e) => { e.preventDefault(); modelBoxes().forEach((cb) => { cb.checked = false; }); showModelsNote(""); savePopupState(); });
    on("models-latest", "click", selectLatest);
    on("link-clear", "click", (e) => { e.preventDefault(); clearLinkFill(); });
    on("options", "click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
    on("open-tab", "click", openInTab);
    on("runs", "click", openRuns);
    on("mode", "click", toggleMode);
    on("step-toggle", "click", toggleStepByStep);
    on("clear-results", "click", async (e) => {
      e.preventDefault();
      const st = await chrome.storage.local.get(KEYS.RUNNING);
      if (st[KEYS.RUNNING]) { showError("stop the run before clearing results"); return; }
      await chrome.storage.local.set({ [KEYS.QUEUE]: [], [KEYS.RUN]: null, [KEYS.LOG]: [], [KEYS.SUMMARY_ACK]: null });
      render();
    });

    on("start", "click", async () => {
      showError("");
      // The include-done override is read and spent by this click, whatever
      // comes of it (a refusal here or by the worker, a cancelled confirm, a
      // started run): it is never carried into a later Start unnoticed.
      const includeDone = $("include-done") ? $("include-done").checked === true : false;
      setIf("include-done", (el) => { el.checked = false; });
      // The "Check only" box is read and spent the same way.
      const checkOnly = $("check-only") ? $("check-only").checked === true : false;
      setIf("check-only", (el) => { el.checked = false; });
      const projects = projectIds();
      const models = selectedModels();
      // Only the empty lists are refused here, for instant feedback; the
      // worker validates the IDs and the options and its reply carries the
      // reason.
      if (!projects.length) return showError("enter at least one project ID");
      if (!models.length) return showError("select at least one model");
      const settings = Object.assign({}, K.DEFAULT_SETTINGS, (await chrome.storage.local.get(KEYS.SETTINGS))[KEYS.SETTINGS] || {});
      const live = settings.live_mode === true;
      // One meaning per run: check only is a dry run's; the worker refuses the combination too.
      if (checkOnly && live) return showError("Check only cannot be combined with FULL RUN: switch to DRY RUN or untick the box");
      // Only a full run asks for a confirmation; a dry run starts at once.
      if (live) {
        // The counts of pairs done and skipped in earlier runs come from the
        // worker's guard (read-only here; the guard runs again at Start).
        const pv = await send({ type: MSG.GUARD_PREVIEW, projects, models });
        const total = projects.length * models.length;
        let msg;
        if (!pv || !pv.ok || typeof pv.total !== "number" || typeof pv.done !== "number" || typeof pv.skipped !== "number") {
          msg = `FULL RUN: this will click Agree and make purchases that bill the project for up to ${total} project/model pair(s). The pairs done or skipped in earlier runs could not be counted (${(pv && pv.error) || "no reply"}).`;
          if (includeDone) msg += ` The cross-run guard is off: pairs already done or skipped in earlier runs will be processed again.`;
        } else if (includeDone) {
          msg = `FULL RUN: this will click Agree and make purchases that bill the project for ${pv.total} project/model pair(s). The cross-run guard is off: pairs already done or skipped in earlier runs will be processed again (${pv.done} done, ${pv.skipped} skipped).`;
        } else {
          msg = `FULL RUN: this will click Agree and make purchases that bill the project for up to ${Math.max(0, pv.total - pv.done - pv.skipped)} of ${pv.total} project/model pair(s). The cross-run guard leaves out ${pv.done} pair(s) done and ${pv.skipped} pair(s) skipped (already enabled) in earlier runs.`;
        }
        // The selection against the latest preset: a strict superset names
        // how many models are not the newest of their line. The selection is
        // what Start sends (ticked models plus extra slugs), so an extra slug
        // counts too. A list without a latest set (nothing dated) says
        // nothing. A model whose page needs a manual consent step is named as
        // a job that fails. The worker lowercases every slug it runs, so the
        // comparison is case-insensitive too (an extra slug typed as
        // "Claude-Fable-5-1" runs as claude-fable-5-1).
        // 0.10.0: the Enable click can commit by itself (no questionnaire).
        msg += ` ${K.ENABLE_COMMITS_NOTE}`;
        const latest = K.latestModelSlugs(currentModels).ticked;
        const lower = models.map((s) => s.toLowerCase());
        const has = (slug) => lower.includes(String(slug).toLowerCase());
        if (latest.length > 0 && models.length > latest.length && latest.every(has)) {
          msg += ` The selection includes ${models.length - latest.length} model(s) that are not the newest of their line.`;
        }
        const manual = currentModels.filter((m) => m.requiresManualConsent && has(m.slug)).map((m) => m.name);
        if (manual.length) {
          msg += manual.length === 1
            ? ` ${manual[0]} needs a manual step on its model page and will fail, not enable.`
            : ` ${joinNames(manual)} need a manual step on their model pages and will fail, not enable.`;
        }
        msg += ` Continue?`;
        const ok = confirm(msg);
        if (!ok) return;
      }
      setIf("start", (el) => { el.disabled = true; });
      // The mode shown (and, for a full run, confirmed) travels with the
      // request; the worker refuses to start if the setting changed in between.
      const reply = await send({ type: MSG.START, projects, models, live, includeDone, checkOnly });
      if (!reply || !reply.ok) { showError((reply && reply.error) || "start failed"); setIf("start", (el) => { el.disabled = false; }); }
      else showLinkBanner(""); // the "Filled from a link" banner ends with the Start it announced
      render();
    });

    on("stop", "click", async () => {
      setIf("stop", (el) => { el.disabled = true; });
      await send({ type: MSG.STOP });
      render();
    });

    // Pause / Resume: the worker reads KEYS.PAUSED at the next job boundary.
    on("pause", "click", async () => {
      showError("");
      const st = await chrome.storage.local.get(KEYS.PAUSED);
      setIf("pause", (el) => { el.disabled = true; });
      const r = await send({ type: st[KEYS.PAUSED] === true ? MSG.RESUME : MSG.PAUSE });
      if (!r || !r.ok) showError((r && r.error) || "pause or resume failed");
      render();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local") render();
    });
    await render();
    // A deep link (tab layout only) fills the form last, after the restored
    // state and the first render, behind its confirm.
    await applyDeepLink();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
