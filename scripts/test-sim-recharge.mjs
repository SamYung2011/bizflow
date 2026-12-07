import assert from "node:assert/strict";
import test from "node:test";
import {
  rechargeAmount, createSimRechargeState, createSimRechargeController,
} from "../root-site/bizflow/app-feedback-sim-recharge.js";
import { assertHonnmonoAdminRequest } from "../root-site/bizflow/app-feedback-api.js";
import {
  isMainAccessRoute, mapHonnmonoAdminPath, maxRequestBytesFor,
} from "../supabase/functions/honnmono-admin/routing.mjs";

const CARD = "898604A0192090090001";
const OTHER = "898604A0192090090002";

test("money uses integer fen for single and full yuan for the mobile batch template", () => {
  for (const [source, fen] of [["1", 100], ["1.25", 125], ["500.00", 50000]]) {
    assert.equal(rechargeAmount(source), fen);
  }
  for (const amount of ["0.99", "500.01", "2.345", "12abc", "10e1", "", "-2", "010"]) {
    assert.equal(rechargeAmount(amount), null);
  }
  assert.equal(rechargeAmount("500", { batch: true }), 500);
  assert.equal(rechargeAmount("12.50", { batch: true }), null);
});

test("selecting and exporting a batch does not create a payment order", async () => {
  const state = createSimRechargeState();
  const calls = [];
  const downloads = [];
  const controller = createSimRechargeController({
    state, signal: new AbortController().signal,
    isActive: () => true, isSimTab: () => true, rerender() {}, focus() {},
    visibleCards: () => [{ iccid: CARD, msisdn: "1060000000123" }, { iccid: OTHER, msisdn: "1440000000456" }],
    download: (file) => downloads.push(file),
    request: async (path, options) => {
      calls.push([path, options.body]);
      return { content: "UEsDBA==", fileName: "fixture.xlsx", count: 2, amountYuan: 50 };
    },
  });
  controller.openBatch();
  controller.choose(CARD, true);
  controller.selectPage();
  controller.setAmount("50");
  assert.deepEqual(calls, []);
  await controller.submit();
  assert.deepEqual(calls, [["/sim/recharge/batch-file", { iccids: [CARD, OTHER], amountYuan: 50 }]]);
  assert.deepEqual(state.file, { count: 2, total: 100 });
  assert.equal(downloads.length, 1);
});

test("single top-up opens with a read and only creates an order on submit", async () => {
  const state = createSimRechargeState();
  const calls = [];
  const order = {
    id: "a".repeat(32), amountFen: 1250, state: "checking", iccid: CARD,
  };
  const controller = createSimRechargeController({
    state, signal: new AbortController().signal,
    isActive: () => true, isSimTab: () => true, rerender() {}, focus() {},
    visibleCards: () => [],
    request: async (path, options) => {
      calls.push([path, options.method ?? "GET", options.body]);
      return { order: options.method === "POST" ? order : null };
    },
  });
  await controller.openSingle(CARD, "1060000000123");
  assert.deepEqual(calls, [[`/sim/recharge/orders?iccid=${CARD}`, "GET", undefined]]);
  controller.setAmount("12.50");
  await controller.submit();
  await controller.submit();
  assert.deepEqual(calls[1], ["/sim/recharge/orders", "POST", { iccid: CARD, amountFen: 1250 }]);
  assert.equal(calls.length, 2);
  assert.equal(state.order.state, "checking");
});

test("only approved admin recharge routes are forwarded", () => {
  const id = "0".repeat(32);
  for (const [method, route] of [
    ["POST", "/sim/recharge/orders"],
    ["POST", "/sim/recharge/batch-file"],
    ["POST", `/sim/recharge/orders/${id}/check`],
  ]) {
    assert.doesNotThrow(() => assertHonnmonoAdminRequest(route, method));
    assert.equal(mapHonnmonoAdminPath(route, method), `/internal/admin${route}`);
    assert.equal(isMainAccessRoute(route, method), false);
    assert.equal(mapHonnmonoAdminPath(route, "DELETE"), "");
  }
  assert.doesNotThrow(() => assertHonnmonoAdminRequest(`/sim/recharge/orders?iccid=${CARD}`, "GET"));
  assert.equal(mapHonnmonoAdminPath("/sim/recharge/orders", "GET"), "/internal/admin/sim/recharge/orders");
  assert.throws(() => assertHonnmonoAdminRequest("/sim/recharge/orders?iccid=1&unexpected=x", "GET"));
  assert.equal(mapHonnmonoAdminPath("/sim/recharge/orders/1/check", "POST"), "");
  const maxRequest = JSON.stringify({
    iccids: Array.from({ length: 20000 }, (_, n) => `898604A019209${String(n).padStart(7, "0")}`),
    amountYuan: 500,
  });
  assert.ok(new TextEncoder().encode(maxRequest).length <= maxRequestBytesFor("/internal/admin/sim/recharge/batch-file"));
});
