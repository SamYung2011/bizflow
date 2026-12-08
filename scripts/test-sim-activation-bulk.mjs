import assert from "node:assert/strict";
import { test } from "node:test";
import { assertHonnmonoAdminRequest, HonnmonoAdminError } from "../root-site/bizflow/app-feedback-api.js";
import { translateAppFeedback } from "../root-site/bizflow/app-feedback-i18n.js";
import { createSimCardController, createSimCardState, renderSimCards } from "../root-site/bizflow/app-feedback-sim.js";

function card(offset, fields = {}) {
  return { iccid: String(89860480192090995900n + BigInt(offset)), msisdn: String(14765004100 + offset),
    canActivate: true, ...fields };
}

function setup(rows, perform) {
  const state = createSimCardState();
  Object.assign(state.cards, { rows, total: rows.length, loaded: true });
  const scope = new AbortController();
  const calls = [];
  const controller = createSimCardController({
    simState: state, scope, isActive: () => !scope.signal.aborted, isSimTab: () => true,
    rerender: () => {}, focus: () => {},
    request: (url, options) => {
      const iccid = url.match(/\/sim\/cards\/([^/]+)\/activation$/)?.[1];
      const method = options.method ?? "GET";
      assertHonnmonoAdminRequest(url, method);
      calls.push({ iccid, method, url });
      return perform({ iccid, method, url });
    },
  });
  const html = (language = "zh") => renderSimCards({
    simState: state, t: (key, values) => translateAppFeedback(language, key, values),
    escapeHtml: (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    formatTime: String, errorCopy: (error) => error.code,
  });
  return { state, bulk: controller.bulkActivation, controller, scope, calls, html };
}

const accepted = (row) => ({ state: "pending", card: { ...row, activationState: "pending" } });
const completed = (row) => ({
  state: "active", lifecycle: { code: "2", label: "已激活" },
  card: { ...row, activationState: "active", canActivate: false, statusLabel: "已激活" },
});

test("page selection excludes suspended and pending cards and cancel does not submit", () => {
  const rows = [card(0), card(1), card(2, { canActivate: false }), card(3, { activationState: "pending" })];
  const { bulk, state, calls, html } = setup(rows, () => { throw new Error("unexpected provider call"); });
  bulk.selectPage(true);
  assert.deepEqual([...state.bulkActivation.selected], rows.slice(0, 2).map((row) => row.iccid));
  assert.equal((html().match(/data-sim-bulk-select-card=/g) || []).length, 2);
  bulk.open();
  assert.match(html(), /確認激活 2 張流量卡/);
  assert.match(html("en"), /Activate 2 SIM cards/);
  assert.match(html("fr"), /Activer 2 cartes SIM/);
  bulk.close();
  assert.deepEqual(calls, []);
  assert.equal(state.bulkActivation.selected.size, 2);
});

test("a confirmation posts only selected cards once, then checks unresolved results independently", async () => {
  const [first, second, untouched] = [card(0), card(1), card(2)];
  let acceptFirst;
  const { bulk, state, calls, html } = setup([first, second, untouched], ({ iccid, method }) => {
    if (method === "GET") return completed(first);
    if (iccid === second.iccid) throw new HonnmonoAdminError("sim_activation_rejected", 409);
    return new Promise((resolve) => { acceptFirst = resolve; });
  });
  bulk.toggle(first.iccid, true);
  bulk.toggle(second.iccid, true);
  bulk.open();
  assert.deepEqual(calls, []);
  const sending = bulk.confirm();
  await bulk.confirm();
  assert.deepEqual(calls.map(({ iccid, method }) => [iccid, method]), [[first.iccid, "POST"], [second.iccid, "POST"]]);
  assert.equal(state.bulkActivation.busy, "POST");
  acceptFirst(accepted(first));
  await sending;
  assert.deepEqual(state.bulkActivation.results.map((row) => row.stage), ["pending", "failed"]);
  assert.match(html(), /移動處理中/);
  await bulk.check();
  assert.deepEqual(calls.filter((call) => call.method === "GET").map((call) => call.iccid), [first.iccid]);
  assert.deepEqual(state.bulkActivation.results.map((row) => row.stage), ["active", "failed"]);
  assert.equal(state.cards.rows[0].statusLabel, "已激活");
  bulk.close();
  bulk.view();
  assert.equal(state.bulkActivation.panel.cards.length, 2);
});

test("a confirmed batch limits the number of simultaneous activation requests", async () => {
  const rows = Array.from({ length: 7 }, (_, index) => card(index));
  const waiting = [];
  let inFlight = 0;
  let peak = 0;
  const { bulk, calls } = setup(rows, ({ iccid }) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    return new Promise((resolve) => {
      waiting.push(() => {
        inFlight -= 1;
        resolve(accepted(rows.find((row) => row.iccid === iccid)));
      });
    });
  });
  bulk.selectPage(true);
  bulk.open();
  const sending = bulk.confirm();
  assert.equal(calls.length, 3);
  for (const expectedTotal of [6, 7, 7]) {
    for (const finish of waiting.splice(0)) finish();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, expectedTotal);
  }
  await sending;
  assert.equal(peak, 3);
});

test("changing pages discards the selection and any unconfirmed batch", async () => {
  const { bulk, state, controller, calls } = setup([card(0), card(1)], () => ({
    items: [card(50)], total: 51,
  }));
  state.cards.total = 51;
  bulk.selectPage(true);
  bulk.open();
  await controller.goToCardsPage(2);
  assert.equal(state.bulkActivation.panel, null);
  assert.equal(state.bulkActivation.selected.size, 0);
  await bulk.confirm();
  assert.deepEqual(calls.map(({ method, url }) => [method, url]), [["GET", "/sim/cards?page=2&size=50"]]);
});

test("visible pending cards can be checked from a new page session using reads only", async () => {
  const row = card(1, { activationState: "pending" });
  const { bulk, state, calls } = setup([row], () => completed(row));
  bulk.view();
  assert.equal(state.bulkActivation.panel.cards.length, 1);
  assert.deepEqual(calls, []);
  await bulk.check();
  assert.equal(state.bulkActivation.results[0].stage, "active");
  assert.deepEqual(calls.map(({ method }) => method), ["GET"]);
});

test("carrier-wide permission errors stop sending the remaining queued cards", async () => {
  const rows = Array.from({ length: 7 }, (_, index) => card(index));
  const { bulk, state, calls, html } = setup(rows, () => {
    throw new HonnmonoAdminError("onelink_activation_not_subscribed", 409);
  });
  bulk.selectPage(true);
  bulk.open();
  await bulk.confirm();
  assert.equal(calls.length, 3);
  assert.deepEqual(state.bulkActivation.results.map(({ stage }) => stage), [
    "failed", "failed", "failed", "skipped", "skipped", "skipped", "skipped",
  ]);
  assert.match(html(), /未提交/);
});

test("a dropped response remains unconfirmed until a later status check finds the attempt", async () => {
  const row = card(1);
  const { bulk, state, calls } = setup([row], ({ method }) => {
    if (method === "POST") throw new TypeError("Failed to fetch");
    return calls.length === 2 ? { state: null, card: row } : accepted(row);
  });
  bulk.selectPage(true);
  bulk.open();
  await bulk.confirm();
  assert.equal(state.bulkActivation.results[0].stage, "unknown");
  await bulk.check();
  assert.equal(state.bulkActivation.results[0].stage, "unknown");
  await bulk.check();
  assert.equal(state.bulkActivation.results[0].stage, "pending");
  assert.deepEqual(calls.map(({ method }) => method), ["POST", "GET", "GET"]);
});

test("leaving the page stops the rest of the queue and confirmation rechecks card eligibility", async () => {
  const rows = Array.from({ length: 5 }, (_, index) => card(index));
  const waiting = [];
  const { bulk, state, scope, calls } = setup(rows, ({ iccid }) => new Promise((resolve) => {
    waiting.push(() => resolve(accepted(rows.find((row) => row.iccid === iccid))));
  }));
  bulk.selectPage(true);
  bulk.open();
  state.cards.rows = [{ ...rows[0], canActivate: false }, ...rows.slice(1)];
  const sending = bulk.confirm();
  assert.deepEqual(calls.map(({ iccid }) => iccid), rows.slice(1, 4).map(({ iccid }) => iccid));
  scope.abort();
  for (const finish of waiting) finish();
  await sending;
  assert.equal(calls.length, 3);
});
