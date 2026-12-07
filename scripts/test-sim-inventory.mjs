import assert from "node:assert/strict";
import test from "node:test";
import { createSimInventoryState, createSimInventoryController } from "../root-site/bizflow/app-feedback-sim-inventory.js";
import { assertHonnmonoAdminRequest } from "../root-site/bizflow/app-feedback-api.js";
import { createSimCardState, renderSimCards } from "../root-site/bizflow/app-feedback-sim.js";
import { appFeedbackCopy, translateAppFeedback } from "../root-site/bizflow/app-feedback-i18n.js";
import { simInventoryCopy } from "../root-site/bizflow/app-feedback-sim-inventory-i18n.js";
import { mapHonnmonoAdminPath, isMainAccessRoute, isAllowedHonnmonoUpstream, upstreamTimeoutFor } from "../supabase/functions/honnmono-admin/routing.mjs";

const ICCID = "89860480192090995900";
function setup(request) {
  const state = createSimInventoryState();
  const context = { active: true, sim: true, loaded: 0, cleared: "", reset: false };
  const controller = createSimInventoryController({ state, request, signal: new AbortController().signal,
    isActive: () => context.active, isSimTab: () => context.sim, rerender() {},
    loadCards: async () => { context.loaded++; }, clearLookup: value => { context.cleared = value; },
    resetPage: () => { context.reset = true; },
  });
  return { state, context, controller };
}

test("auto-open loads local cards and resumes sync; force applies only to the first batch", async () => {
  const calls = [];
  const f = setup(async (path, options) => { calls.push([path, options]); return { done: calls.length === 2, added: 1 }; });
  await f.controller.openCards();
  assert.equal(f.context.loaded, 3);
  assert.equal(f.state.result.done, true);
  assert.equal(f.state.syncing, false);
  calls.length = 0;
  await f.controller.syncCards({ force: true });
  assert.deepEqual(calls.map(call => call[1].body.force), [true, false]);
});

test("leaving the tab stops further batches and duplicate sync clicks share a run", async () => {
  let resolve, calls = 0;
  const f = setup(() => { calls++; return new Promise(r => { resolve = r; }); });
  const job = f.controller.syncCards();
  await f.controller.syncCards();
  f.context.sim = false;
  resolve({ done: false });
  await job;
  assert.equal(calls, 1);
  assert.equal(f.context.loaded, 0);
  assert.equal(f.state.syncing, false);
});

test("denied group permission pauses automatic attempts while manual sync can retry", async () => {
  let calls = 0;
  const error = Object.assign(new Error("denied"), { code: "onelink_group_not_subscribed" });
  const f = setup(async () => {
    calls += 1;
    if (calls === 1) throw error;
    return { done: true, added: 1 };
  });
  await f.controller.openCards();
  assert.equal(f.state.syncError, error);
  await f.controller.openCards();
  assert.equal(calls, 1);
  await f.controller.syncCards({ force: true });
  assert.equal(calls, 2);
  assert.equal(f.state.syncError, null);
  assert.equal(f.state.result.done, true);
});

test("failed or malformed sync stops without clearing local list", async () => {
  for (const reply of [null, {}]) {
    const f = setup(async () => reply);
    await f.controller.openCards();
    assert.equal(f.context.loaded, 1);
    assert.equal(f.state.syncError.code, "responseError");
    assert.equal(f.state.syncing, false);
  }
});

test("deletion requires explicit confirmation, cancellation sends nothing, success reloads", async () => {
  const calls = [];
  const f = setup(async (path, options) => { calls.push([path, options]); return { deleted: true }; });
  f.controller.beginDelete(ICCID);
  f.controller.cancelDelete();
  await f.controller.confirmDelete();
  assert.equal(calls.length, 0);
  f.controller.beginDelete(ICCID);
  await f.controller.confirmDelete();
  assert.equal(calls[0][0], `/sim/cards/${ICCID}`);
  assert.equal(calls[0][1].method, "DELETE");
  assert.equal(f.context.cleared, ICCID);
  assert.equal(f.state.deleted, ICCID);
  assert.equal(f.context.reset, true);
  assert.equal(f.context.loaded, 1);
});

test("failed delete keeps confirmation and list", async () => {
  const f = setup(async () => { throw new Error("offline"); });
  f.controller.beginDelete(ICCID);
  await f.controller.confirmDelete();
  assert.equal(f.state.pendingDelete, ICCID);
  assert.equal(f.context.loaded, 0);
  assert.equal(f.state.deleteError.message, "offline");
});

test("disposed sync results do not mutate the view", async () => {
  let resolve;
  const f = setup(() => new Promise(r => { resolve = r; }));
  const job = f.controller.syncCards();
  f.context.active = false;
  resolve({ done: true, added: 5 });
  await job;
  assert.equal(f.state.result, null);
  assert.equal(f.context.loaded, 0);
});

test("inventory routes stay admin-only and reject unsupported methods and traversal", () => {
  for (const [path, method] of [["/sim/cards/sync", "POST"], [`/sim/cards/${ICCID}`, "DELETE"]]) {
    assert.doesNotThrow(() => assertHonnmonoAdminRequest(path, method));
    assert.equal(mapHonnmonoAdminPath(path, method), `/internal/admin${path}`);
    assert.equal(isAllowedHonnmonoUpstream(new URL(`https://app-api.honnmono.top/internal/admin${path}`)), true);
    assert.equal(isMainAccessRoute(path, method), false);
  }
  for (const [path, method] of [["/sim/cards/sync", "DELETE"], ["/sim/cards/../cards", "DELETE"], [`/sim/cards/${ICCID}`, "POST"]]) {
    assert.throws(() => assertHonnmonoAdminRequest(path, method));
    assert.equal(mapHonnmonoAdminPath(path, method), "");
  }
  assert.equal(upstreamTimeoutFor("/internal/admin/sim/cards/sync"), 60_000);
});

test("inventory messages exist in all languages and confirmation values are escaped", () => {
  for (const language of ["zh", "en", "fr"]) {
    for (const key of Object.keys(simInventoryCopy.zh)) assert.equal(typeof appFeedbackCopy[language][key], "string");
    const state = createSimCardState();
    state.inventory.pendingDelete = '<img src=x onerror="alert(1)">';
    const html = renderSimCards({ simState: state, t: (key, values) => translateAppFeedback(language, key, values),
      escapeHtml: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
      formatTime: String, errorCopy: String });
    assert.ok(html.includes("data-sim-delete-confirm"));
    assert.ok(html.includes("data-sim-sync"));
    assert.ok(!html.includes("<img src=x"));
  }
});
