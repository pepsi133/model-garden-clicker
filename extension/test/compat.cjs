/*
 * 1.1.0 backward compatibility (docs/scoping/05-enable-without-form.md,
 * "Backward compatibility" and "Test plan, layer 6"). The owner moves from
 * 1.0.0 (or 0.9.0) by a store update or by a ZIP install plus a settings import, and
 * may go back. The 1.0.0 and 0.9.0 code are committed snapshots under
 * fixtures/v1.0.0/ and fixtures/v0.9.0/ (constants.js and runlog.js at tag v1.0.0), so the
 * test also runs in a shallow clone. Checks:
 *   - fixtures/settings-0.9.0.json (built by the 0.9.0 buildConfig) imports
 *     into 1.1.0 with no error and no notice; the missing
 *     timing.enable_confirm_ms keeps its default;
 *   - a 1.1.0 export is still schema 1 and the 1.0.0 parseConfig reads it
 *     with ok and exactly one notice, for timing.enable_confirm_ms;
 *   - the old timing-only format accepts the new key;
 *   - a file that tries to set a dry-run Enable permission sets nothing;
 *   - a run-log database written by the 1.0.0 runlog.js (schema v2) opens
 *     in 1.1.0 with no upgrade and its runs list; a 1.1.0 record with
 *     the enable fields reads back in 1.0.0 (a downgrade);
 *   - the content scripts and the worker read a 1.0.0 job record (no
 *     enable fields) as nothing on record.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const E = require("./lib/env.cjs");
const { ok } = E;
const fakeIDB = require("./lib/fake-idb.cjs");

const FIX = path.join(__dirname, "fixtures");
const OLD = path.join(FIX, "v1.0.0");

/** A fresh context with constants.js (and optionally runlog.js) from `dir` or from the extension. */
function load(files) {
  const c = vm.createContext({ console, crypto: globalThis.crypto, indexedDB: fakeIDB, IDBKeyRange: fakeIDB.IDBKeyRange, setTimeout, clearTimeout, structuredClone });
  c.globalThis = c;
  for (const f of files) vm.runInContext(fs.readFileSync(f, "utf8"), c, { filename: f });
  return c;
}
const NEW_K = load([path.join(E.EXT, "common/constants.js")]).MGC;
const OLD_K = load([path.join(OLD, "constants.js")]).MGC;

(async () => {
  console.log("--- the settings file");
  {
    const file = JSON.parse(fs.readFileSync(path.join(FIX, "settings-0.9.0.json"), "utf8"));
    ok(file.schema === 1 && file.app === "model-garden-clicker" && !("enable_confirm_ms" in file.timing), "fixture: a 0.9.0 export (schema 1, no enable_confirm_ms)");
    const r = NEW_K.parseConfig(file);
    ok(r.ok === true && r.errors.length === 0 && r.notices.length === 0, "a 0.9.0 export imports into 1.1.0 with no error and no notice", JSON.stringify({ errors: r.errors, notices: r.notices }));
    ok(r.values.timing.confirm_ms === 30000 && r.values.timing.watchdog_min === 12 && r.values.settings.step_by_step === true && r.values.popup.models.join() === "claude-haiku-4-5,claude-sonnet-4-6", "its values come through");
    const merged = NEW_K.timingFrom(r.values.timing);
    ok(merged.enable_confirm_ms === 90000 && NEW_K.validateTiming(r.values.timing).ok, "the missing enable_confirm_ms keeps the default (90 s) and the timing validates", JSON.stringify(merged));

    const f10 = JSON.parse(fs.readFileSync(path.join(FIX, "settings-1.0.0.json"), "utf8"));
    const r10 = NEW_K.parseConfig(f10);
    ok(r10.ok === true && r10.errors.length === 0 && r10.notices.length === 0 && r10.values.settings.api_enable_policy === "ask" && r10.values.settings.api_enable_overrides === "tf-proj: never", "a 1.0.0 export (with the API-enablement policy) imports into 1.1.0 with no error and no notice, the policy kept", JSON.stringify({ errors: r10.errors, notices: r10.notices }));

    const stored = { settings: Object.assign({}, NEW_K.DEFAULT_SETTINGS, { business_name: "x", live_mode: true }), popup_state: { projects: "proj-one", models: ["claude-haiku-4-5"], extra: "" }, timing: { enable_confirm_ms: 120000 } };
    const out = NEW_K.buildConfig(stored);
    ok(out.schema === 1 && NEW_K.CONFIG_SCHEMA === 1 && out.timing.enable_confirm_ms === 120000 && !("live_mode" in out.settings), "a 1.1.0 export: still schema 1, carries enable_confirm_ms, never the mode", JSON.stringify(out.timing));
    const back = OLD_K.parseConfig(JSON.parse(JSON.stringify(out)));
    ok(back.ok === true && back.notices.length === 1 && back.notices[0] === "timing.enable_confirm_ms is not a known key", "the 1.0.0 parseConfig reads it: ok, one notice for timing.enable_confirm_ms (a downgrade works)", JSON.stringify(back));
    const timingOnly = NEW_K.parseConfig({ confirm_ms: 30000, enable_confirm_ms: 60000 });
    ok(timingOnly.ok && timingOnly.format === "timing" && timingOnly.values.timing.enable_confirm_ms === 60000, "the old timing-only format accepts the new key", JSON.stringify(timingOnly));
    const bad = NEW_K.parseConfig({ timing: { enable_confirm_ms: 5000 } });
    ok(!bad.ok && bad.errors.some((e) => /timing\.enable_confirm_ms must be an integer between 10000 and 600000/.test(e)), "enable_confirm_ms is bounded 10000-600000", JSON.stringify(bad.errors));
    const sneaky = NEW_K.parseConfig({ app: "model-garden-clicker", schema: 1, dry_enable_allowed: true, settings: { live_mode: true, dry_enable_allowed: true }, popup: { dryEnableAllowed: true } });
    ok(sneaky.ok && Object.keys(sneaky.values.settings).length === 0 && Object.keys(sneaky.values.popup).length === 0 && sneaky.notices.length === 4, "a file that tries to let a dry run click Enable sets nothing (notices only)", JSON.stringify(sneaky));
  }

  console.log("--- the run-log database");
  {
    fakeIDB.reset();
    const oldRL = load([path.join(OLD, "constants.js"), path.join(OLD, "runlog.js")]).MGC_RUNLOG;
    const newRL = load([path.join(E.EXT, "common/constants.js"), path.join(E.EXT, "common/runlog.js")]).MGC_RUNLOG;
    ok(oldRL.DB_VERSION === 2 && newRL.DB_VERSION === 2 && oldRL.DB_NAME === newRL.DB_NAME, "the database schema is unchanged (v2)");
    await oldRL.create({ runId: "old-run", startedAt: Date.UTC(2026, 10, 29), live: true }, [{ projectId: "p", modelSlug: "claude-haiku-4-5", status: "pending" }], false);
    await oldRL.update("old-run", { finishedAt: Date.UTC(2026, 10, 29) + 1, reason: "all jobs processed", results: [{ projectId: "p", modelSlug: "claude-haiku-4-5", status: "done", agreeClicked: true, message: "enabled: Agree clicked and confirmation observed" }] });
    const opensBefore = fakeIDB.openCount;
    const listed = await newRL.list();
    ok(listed.length === 1 && listed[0].runId === "old-run" && listed[0].results[0].status === "done" && listed[0].results[0].agreeClicked === true, "a 1.0.0 run opens and lists in 1.1.0", JSON.stringify(listed));
    ok(fakeIDB.openCount > opensBefore, "1.1.0 opened the 1.0.0 database");
    await newRL.create({ runId: "new-run", startedAt: Date.UTC(2026, 11, 1), live: true }, [], false);
    await newRL.update("new-run", { finishedAt: Date.UTC(2026, 11, 1) + 1, reason: "all jobs processed", results: [{ projectId: "q", modelSlug: "claude-haiku-4-5", status: "done", enableClicked: true, enableCommitted: true, message: "enabled: Enable clicked and the enabled state seen on the model page (no questionnaire)" }] });
    const fromNew = (await newRL.list()).find((x) => x.runId === "new-run");
    ok(fromNew && fromNew.results[0].enableCommitted === true && fromNew.results[0].enableClicked === true, "1.1.0 keeps the enable fields in its run record (the cross-run guard reads them)", JSON.stringify(fromNew && fromNew.results));
    const downgraded = (await oldRL.list()).map((x) => x.runId).sort();
    ok(downgraded.join() === "new-run,old-run", "after a downgrade, 1.0.0 lists both runs (same statuses, additive fields)", downgraded.join());
    const statuses = Object.values(NEW_K.STATUS).sort().join();
    ok(statuses === Object.values(OLD_K.STATUS).sort().join(), "no new job status (D2): the 1.0.0 Runs page and popup render every 1.1.0 result", statuses);
  }

  console.log("--- 0.9.0 (the version before 1.0.0)");
  {
    const K09 = load([path.join(FIX, "v0.9.0", "constants.js")]).MGC;
    const stored = { settings: Object.assign({}, NEW_K.DEFAULT_SETTINGS, { business_name: "x" }), popup_state: { projects: "proj-one", models: ["claude-haiku-4-5"], extra: "" }, timing: { enable_confirm_ms: 120000 } };
    const back = K09.parseConfig(JSON.parse(JSON.stringify(NEW_K.buildConfig(stored))));
    ok(back.ok === true && back.notices.slice().sort().join("|") === ["settings.api_enable_policy is not a known key", "settings.api_enable_overrides is not a known key", "timing.enable_confirm_ms is not a known key"].sort().join("|"), "a 1.1.0 export reads in 0.9.0: ok, three notices (CHANGELOG 1.1.0 Compatibility)", JSON.stringify(back.notices));
    fakeIDB.reset();
    const rl09 = load([path.join(FIX, "v0.9.0", "constants.js"), path.join(FIX, "v0.9.0", "runlog.js")]).MGC_RUNLOG;
    const rlNew = load([path.join(E.EXT, "common/constants.js"), path.join(E.EXT, "common/runlog.js")]).MGC_RUNLOG;
    ok(rl09.DB_VERSION === rlNew.DB_VERSION && rl09.DB_NAME === rlNew.DB_NAME, "the 0.9.0 run-log schema is the same database and version");
    await rl09.create({ runId: "r09", startedAt: Date.UTC(2026, 9, 13), live: true }, [], false);
    await rl09.update("r09", { finishedAt: Date.UTC(2026, 9, 13) + 1, reason: "all jobs processed", results: [{ projectId: "p", modelSlug: "claude-haiku-4-5", status: "done", agreeClicked: true, message: "enabled" }] });
    const listed = await rlNew.list();
    ok(listed.length === 1 && listed[0].runId === "r09" && listed[0].results[0].agreeClicked === true, "a 0.9.0 run opens and lists in 1.1.0", JSON.stringify(listed));
    await rlNew.create({ runId: "r11", startedAt: Date.UTC(2026, 11, 3), live: true }, [], false);
    await rlNew.update("r11", { finishedAt: Date.UTC(2026, 11, 3) + 1, reason: "all jobs processed", results: [{ projectId: "q", modelSlug: "claude-haiku-4-5", status: "done", enableClicked: true, enableCommitted: true, message: "enabled" }] });
    ok((await rl09.list()).map((x) => x.runId).sort().join() === "r09,r11", "after a downgrade, 0.9.0 lists both runs");
    ok(Object.values(K09.PHASE).every((p) => Object.values(NEW_K.PHASE).includes(p)) && Object.values(K09.CONFIRM_STEP).every((p) => Object.values(NEW_K.CONFIRM_STEP).includes(p)) && K09.JOB_UPDATE_FIELDS.every((x) => NEW_K.JOB_UPDATE_FIELDS.includes(x)) && Object.values(K09.STATUS).every((x) => Object.values(NEW_K.STATUS).includes(x)), "every 0.9.0 phase, step, job field and status is still known");
  }

  console.log("--- a 1.0.0 job record");
  {
    const old = { projectId: "p", modelSlug: "claude-haiku-4-5", status: "running", phase: "model", productId: null, agreeClicked: false };
    ok(NEW_K.purchaseOnRecord(old) === false && NEW_K.mayHavePurchased(old, { phase: "model_enable" }) === false && NEW_K.enablePending(old, null) === false, "no enable fields: nothing on record, nothing pending");
    ok(NEW_K.purchaseOnRecord(Object.assign({}, old, { agreeClicked: true })) === true, "control: agreeClicked still counts");
    ok(NEW_K.enablePending(Object.assign({}, old, { enableClicked: true }), { phase: "model_enable" }) === true && NEW_K.enablePending(Object.assign({}, old, { enableClicked: true }), { phase: "questionnaire" }) === false, "control: an Enable click counts only while its outcome is pending (phase model_enable)");
    ok(NEW_K.JOB_UPDATE_FIELDS.slice(0, 4).join() === OLD_K.JOB_UPDATE_FIELDS.slice(0, 4).join() && OLD_K.JOB_UPDATE_FIELDS.every((f) => NEW_K.JOB_UPDATE_FIELDS.includes(f)), "every 1.0.0 job field is still accepted");
    ok(Object.values(OLD_K.PHASE).every((p) => Object.values(NEW_K.PHASE).includes(p)) && Object.values(OLD_K.CONFIRM_STEP).every((p) => Object.values(NEW_K.CONFIRM_STEP).includes(p)), "every 1.0.0 phase and step is still known");
  }

  console.log("--- the manifest");
  {
    const m = JSON.parse(fs.readFileSync(path.join(E.EXT, "manifest.json"), "utf8"));
    ok(JSON.stringify(m.permissions) === JSON.stringify(["storage", "alarms"]) && JSON.stringify(m.host_permissions) === JSON.stringify(["https://console.cloud.google.com/*"]) && m.minimum_chrome_version === "116", "same permissions, host permission and minimum Chrome version as 1.0.0 (a store update needs no new consent)", JSON.stringify([m.permissions, m.host_permissions, m.minimum_chrome_version]));
  }

  E.finish("compat");
})();
