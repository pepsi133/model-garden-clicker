/*
 * A handler context for a FULL RUN in jsdom: an in-memory copy of the
 * storage the Enable and Agree guards re-read (run, settings, current job
 * and phase, queue), updated by ctx.setPhase and ctx.updateJob as the
 * worker would. o.live false makes a dry run; o.stepByStep turns the
 * step-by-step setting on; o.onRefresh(n, state) runs before the n-th
 * refresh (n from 1), so a test can change storage between the guard's
 * two checks; o.updateFails(fields) makes an update return { ok: false }.
 */
"use strict";
function liveCtx(env, opts) {
  const o = opts || {};
  const live = o.live !== false;
  const job = Object.assign({ projectId: "proj-one", modelSlug: env.S.urlModelSlug() || "claude-haiku-4-5", startedAt: Date.now(), status: "running" }, o.job || {});
  const state = {
    running: true, stopRequested: false,
    run: { runId: "run-1", live },
    settings: Object.assign({ live_mode: live, step_by_step: o.stepByStep === true }, o.settings || {}),
    current: { jobIndex: 0, phase: "navigate" },
    queue: [job]
  };
  const logs = [], marks = [], steps = [], phases = [], updates = [];
  let refreshes = 0;
  const ctx = {
    runId: "run-1", jobIndex: 0, job: Object.assign({}, job), settings: state.settings,
    state, logs, marks, steps, phases, updates,
    log: (m) => logs.push(m), mark: (m) => marks.push(m), step: (m) => steps.push(m),
    setPhase: async (p, awaiting) => { phases.push(awaiting ? `${p}:${awaiting}` : p); state.current = Object.assign({}, state.current, { phase: p, awaiting: awaiting || null }); return { ok: true }; },
    updateJob: async (fields) => {
      updates.push(fields);
      if (typeof o.updateFails === "function" && o.updateFails(fields)) return { ok: false };
      Object.assign(state.queue[0], fields);
      return { ok: true };
    },
    assertMayAct: async () => {},
    refresh: async () => {
      refreshes += 1;
      if (typeof o.onRefresh === "function") o.onRefresh(refreshes, state);
      return JSON.parse(JSON.stringify(state));
    },
    requestStop: async () => { state.stopRequested = true; }
  };
  return ctx;
}
module.exports = { liveCtx };
