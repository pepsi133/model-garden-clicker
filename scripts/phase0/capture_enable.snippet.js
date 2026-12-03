// Phase 0 capture (docs/scoping/05-enable-without-form.md). Paste this whole file,
// unchanged, into the DevTools Console of a Model Garden model page in your own Chrome.
//
// What it does: it reads the page once a second for 90 s and keeps the samples in
// memory in this tab only. It never clicks, types, sends, stores or loads anything.
// At the start it asks, in a browser prompt, for extra strings to hide (project display
// name, organization, your name). The project ID from the URL is always hidden. The
// prompt input does not go into the DevTools console history, so do not type the
// values into the Console itself.
//
// After "done": run  copy(__mgcCapture.result())  and paste into a local file.
// Everything is gone when you close or reload the tab. A full reload also ends the capture.
(() => {
  "use strict";
  if (window.__mgcCapture && window.__mgcCapture.running) window.__mgcCapture.stop();

  const SECONDS = 90;
  const STACK = "vai-model-garden-call-to-action-button-stack";
  const REQ = "vertex-ai-request-access-button";
  const STUDIO = "vertex-ai-open-generation-ai-studio-button";
  const KEEP_ATTRS = ["class", "role", "aria-label", "aria-disabled", "disabled", "type", "data-prober"];
  const EXCLUDE = 'header, [role="banner"], cfc-platform-bar, nav, [aria-label*="account" i]';

  // ---- strings to hide: the URL's project ID, plus what the prompt gives (never stored)
  const hide = [];
  const urlProject = new URLSearchParams(location.search).get("project");
  if (urlProject) hide.push([urlProject, "[PROJECT]"]);
  const extra = window.prompt("MG capture: extra strings to hide, separated by | (project display name, org, your name). Leave empty for none.", "") || "";
  for (const s of extra.split("|").map((x) => x.trim()).filter((x) => x.length >= 3)) hide.push([s, "[REDACTED]"]);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hideRes = hide.map(([v, label]) => [new RegExp(escapeRe(v), "gi"), label]);

  const redact = (s) => {
    let out = String(s);
    for (const [re, label] of hideRes) out = out.replace(re, label);
    return out
      .replace(/([?&]?[\w-]*project[\w-]*=)[^&\s"']*/gi, "$1")
      .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[EMAIL]")
      .replace(/\b[A-F0-9]{6}-[A-F0-9]{6}-[A-F0-9]{6}\b/gi, "[BILLING]")
      .replace(/\d{6,}/g, "[NUM]");
  };
  const redactDeep = (v) => {
    if (typeof v === "string") return redact(v);
    if (Array.isArray(v)) return v.map(redactDeep);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]));
    return v;
  };

  // ---- read-only helpers
  const excluded = (el) => !!el.closest(EXCLUDE);
  const visible = (el) => {
    if (excluded(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const text = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
  const skeleton = (el) => {
    // Tags and a few attributes only; every text node is dropped.
    const tag = el.tagName.toLowerCase();
    let s = "<" + tag;
    for (const a of el.attributes) if (KEEP_ATTRS.includes(a.name)) s += ` ${a.name}="${cut(a.value, 200).replace(/"/g, "")}"`;
    s += ">";
    for (const c of el.children) s += skeleton(c);
    return s + "</" + tag + ">";
  };
  const visibleAll = (sel) => Array.from(document.querySelectorAll(sel)).filter(visible);

  // The tag chain above an element (tags only, no text), for locating the Enable area.
  const chain = (el, n) => { const c = []; for (let e = el, i = 0; e && i < n; e = e.parentElement, i++) c.push(e.tagName.toLowerCase()); return c.join(" < "); };
  // The area around Enable: the call-to-action stack when it is there and not excluded,
  // else the parent of the request-access wrapper (run 1 found the wrapper without the stack).
  const area = () => {
    const stack = document.querySelector(STACK);
    if (stack && !excluded(stack)) return { el: stack, how: "stack" };
    const req = document.querySelector(REQ);
    if (req && req.parentElement) return { el: req.parentElement, how: stack ? "request-access parent (stack excluded)" : "request-access parent (no stack)" };
    return { el: null, how: stack ? "stack excluded, no request-access" : "none" };
  };

  const sample = () => {
    const a = area();
    const stackOk = !!a.el;
    const stack = a.el;
    const reqEl = document.querySelector(REQ);
    const ctas = stackOk ? Array.from(stack.querySelectorAll("button, a, [role=button]")) : [];
    const enable = (reqEl && Array.from(reqEl.querySelectorAll("button")).find((b) => text(b) === "Enable")) || ctas.find((b) => text(b) === "Enable") || null;
    const dialogs = visibleAll("mat-dialog-container");
    // Cheap text test first; layout is measured only for the few exact matches.
    const chip = Array.from(document.querySelectorAll("span, div, p, mat-chip, [role=status]"))
      .some((e) => e.childElementCount <= 1 && text(e) === "Enabled" && visible(e));
    return {
      fields: {
        url_path: location.pathname,
        area_found_by: a.how,
        stack_in_excluded_zone: !!(document.querySelector(STACK) && excluded(document.querySelector(STACK))),
        request_access_chain: reqEl ? chain(reqEl, 10) : "",
        has_request_access: !!document.querySelector(REQ),
        has_studio: !!document.querySelector(STUDIO),
        enable_button: enable
          ? { present: true, disabled: enable.disabled === true || enable.getAttribute("aria-disabled") === "true", aria_busy: enable.getAttribute("aria-busy") || "" }
          : { present: false },
        cta_texts: ctas.filter(visible).map((b) => cut(text(b), 80)).filter(Boolean).slice(0, 10),
        enabled_chip: chip,
        dialogs: dialogs.map((d) => ({
          title: cut(text(d.querySelector("[mat-dialog-title], .mat-mdc-dialog-title, h1, h2") || d).slice(0, 300), 300),
          text: cut(text(d), 300),
          buttons: Array.from(d.querySelectorAll("button")).map((b) => cut(text(b), 80)).filter(Boolean),
          checkboxes: d.querySelectorAll("mat-checkbox, input[type=checkbox]").length
        })),
        snackbars: visibleAll('mat-snack-bar-container, [role="alert"]').map((e) => cut(text(e), 200)).filter(Boolean),
        banners: visibleAll("cfc-message").map((e) => cut(text(e), 200)).filter(Boolean)
      },
      near: stackOk && stack.parentElement ? cut(text(stack.parentElement), 400) : "",
      stack: stackOk ? skeleton(stack).slice(0, 4000) : "",
      dialog: dialogs.length ? skeleton(dialogs[dialogs.length - 1]).slice(0, 4000) : ""
    };
  };

  // ---- sampling: first sample, then only changes, then the last one
  const st = { running: true, timer: null, sec: 0, last: "", samples: [], before: "", after: "", dialogs: [], t0: Date.now(), clicks: [] };
  // Passive listener: notes WHEN you click Enable (seconds since start), never what else.
  // It does not change, stop or delay the click.
  const onClick = (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest("button, a, [role=button]") : null;
    if (t && text(t) === "Enable" && !t.closest("mat-dialog-container") && st.clicks.length < 5) {
      st.clicks.push({ t_s: Math.round((Date.now() - st.t0) / 100) / 10, trusted: ev.isTrusted === true, in_request_access: !!t.closest(REQ) });
    }
  };
  document.addEventListener("click", onClick, { capture: true, passive: true });
  const record = (t, s, extraFields) => {
    const key = JSON.stringify(s.fields);
    if (key === st.last && !extraFields) return;
    st.last = key;
    st.samples.push(Object.assign({ t_s: t }, s.fields, extraFields || {}));
  };
  const keep = (s) => {
    st.after = s.stack;
    if (s.dialog && !st.dialogs.includes(s.dialog) && st.dialogs.length < 5) st.dialogs.push(s.dialog);
  };
  const finish = (why) => {
    if (!st.running) return;
    clearInterval(st.timer);
    document.removeEventListener("click", onClick, { capture: true });
    st.running = false;
    const s = sample();
    keep(s);
    record(st.sec, s, { end: why });
    console.log(`MG capture: ${why}. Now run: copy(__mgcCapture.result())`);
  };

  const first = sample();
  st.before = first.stack;
  keep(first);
  record(0, first, { near_enable_text: first.near });
  if (!first.stack) console.warn("MG capture: neither the call-to-action stack nor the Enable wrapper is on the page. Wait for the page, reload, and paste again.");
  else console.log(`MG capture: Enable area found by: ${first.fields.area_found_by}`);
  console.log(`MG capture: recording for ${SECONDS} s. Click Enable by hand now. Stop early: __mgcCapture.stop()`);

  st.timer = setInterval(() => {
    st.sec += 1;
    const s = sample();
    keep(s);
    record(st.sec, s);
    if (st.sec >= SECONDS) finish("done");
  }, 1000);

  window.__mgcCapture = {
    get running() { return st.running; },
    stop() { finish("stopped"); },
    result() {
      return JSON.stringify(redactDeep({
        capture: "mg-phase0-v2",
        enable_clicks: st.clicks,
        hidden_strings: hide.length,
        structure_before: st.before,
        structure_after: st.after,
        dialog_structures: st.dialogs,
        samples: st.samples
      }), null, 2) + "\n";
    }
  };
})();
