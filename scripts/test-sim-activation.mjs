import assert from "node:assert/strict";
import { test } from "node:test";
import { assertHonnmonoAdminRequest } from "../root-site/bizflow/app-feedback-api.js";
import { translateAppFeedback } from "../root-site/bizflow/app-feedback-i18n.js";
import { createSimCardController, createSimCardState, renderSimCards } from "../root-site/bizflow/app-feedback-sim.js";
import {
  isAllowedHonnmonoUpstream, isMainAccessRoute, mapHonnmonoAdminPath, upstreamTimeoutFor,
} from "../supabase/functions/honnmono-admin/routing.mjs";

const sim = { iccid: "89860480192090995900", msisdn: "14765004176", canActivate: true };
const path = `/sim/cards/${sim.iccid}/activation`;

function setup(handler, row = sim) {
  const state = createSimCardState();
  state.cards.rows = [row];
  state.cards.total = 1;
  state.cards.loaded = true;
  const calls = [];
  const controller = createSimCardController({
    simState: state, scope: { signal: new AbortController().signal },
    isActive: () => true, isSimTab: () => true, rerender: () => {}, focus: () => {},
    request: (url, options) => {
      assertHonnmonoAdminRequest(url, options.method);
      calls.push([url, options.method]);
      return handler();
    },
  });
  const html = (language = "zh") => renderSimCards({
    simState: state, t: (key, values) => translateAppFeedback(language, key, values),
    escapeHtml: String, formatTime: String, errorCopy: (error) => error.code,
  });
  return { state, activation: controller.activation, calls, html };
}

test("activation requires confirmation and a double click sends one request", async () => {
  let finish;
  const { activation, calls, html } = setup(() => new Promise((resolve) => { finish = resolve; }));
  assert.match(html(), /data-sim-activation-open/);
  activation.open(sim.iccid);
  assert.deepEqual(calls, []);
  assert.match(html(), /確認激活/);
  assert.match(html("en"), /Confirm activation/);
  assert.match(html("fr"), /Confirmer l’activation/);
  const submission = activation.confirm();
  await activation.confirm();
  assert.deepEqual(calls, [[path, "POST"]]);
  finish({ state: "pending", card: { ...sim, activationState: "pending" } });
  await submission;
  assert.match(html(), /移動處理中/);
  assert.doesNotMatch(html(), /data-sim-activation-confirm/);
});

test("a pending activation can be reopened and reflects the confirmed lifecycle", async () => {
  const activeStatus = { code: "2", label: "已激活", changedAt: "20261207104200" };
  const activeRow = { ...sim, canActivate: false, statusLabel: "已激活", activationState: "active" };
  const { state, activation, calls, html } = setup(
    async () => ({ state: "active", card: activeRow, lifecycle: activeStatus }),
    { ...sim, activationState: "pending" },
  );
  state.lookup = { query: { iccid: sim.iccid } };
  await activation.open(sim.iccid);
  assert.deepEqual(calls, [[path, "GET"]]);
  assert.deepEqual(state.lookup.status, activeStatus);
  assert.deepEqual(state.cards.rows, [activeRow]);
  assert.doesNotMatch(html(), /data-sim-activation-open/);
});

test("ineligible cards have no activation action", () => {
  const { activation, calls, html } = setup(() => { throw new Error("unexpected request"); }, {
    ...sim, canActivate: false, statusLabel: "停機",
  });
  activation.open(sim.iccid);
  assert.deepEqual(calls, []);
  assert.doesNotMatch(html(), /data-sim-activation-open/);
});

test("the browser and proxy only allow the two administrator activation methods", () => {
  const upstream = `/internal/admin${path}`;
  for (const method of ["GET", "POST"]) {
    assert.doesNotThrow(() => assertHonnmonoAdminRequest(path, method));
    assert.equal(mapHonnmonoAdminPath(path, method), upstream);
    assert.equal(isMainAccessRoute(path, method), false);
  }
  assert.equal(mapHonnmonoAdminPath(path, "DELETE"), "");
  assert.equal(mapHonnmonoAdminPath("/sim/cards/123/activation", "POST"), "");
  assert.throws(() => assertHonnmonoAdminRequest(path, "DELETE"));
  assert.throws(() => assertHonnmonoAdminRequest("/sim/cards/123/activation", "POST"));
  assert.equal(isAllowedHonnmonoUpstream(new URL(upstream, "https://app-api.honnmono.top")), true);
  assert.equal(upstreamTimeoutFor(upstream), 60_000);
});
