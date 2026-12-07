import assert from "node:assert/strict";
import test from "node:test";

import { assertHonnmonoAdminRequest } from "../root-site/bizflow/app-feedback-api.js";
import {
  canCreateRecharge, createSimAccountsController, createSimAccountsState, parseRechargeAmount,
} from "../root-site/bizflow/app-feedback-sim-accounts.js";
import { renderSimAccounts } from "../root-site/bizflow/app-feedback-sim-accounts-view.js";
import { createSimCardController, createSimCardState } from "../root-site/bizflow/app-feedback-sim.js";
import { translateAppFeedback } from "../root-site/bizflow/app-feedback-i18n.js";
import {
  isAllowedHonnmonoUpstream, isMainAccessRoute, mapHonnmonoAdminPath,
  maxRequestBytesFor, MAX_REQUEST_JSON_BYTES,
} from "../supabase/functions/honnmono-admin/routing.mjs";

const ACCOUNT = "800000654006";
const PATH = "/sim/accounts/" + ACCOUNT + "/recharge";
const ORDER = "a".repeat(32);
const ROW = { id: ACCOUNT, tail: "654006", cardCount: 10, stoppedCount: 10, arrearsFen: 1018 };
const PAYMENT = { url: "https://pay.it.10086.cn/gateway/pay?test=only", qrSvg: "PHN2Zy8+" };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function makeController(handler, options = {}) {
  const state = createSimAccountsState();
  state.rows = [ROW];
  const lifetime = new AbortController();
  const calls = [];
  const clocks = [];
  const timers = new Map();
  let id = 0;
  let visible = true;
  let time = Date.now();
  const order = (status, payment = null) => ({
    id: ORDER, accountId: ACCOUNT, amountFen: 1018, expiresAt: time + 30_000, state: status, payment,
  });
  const ctl = createSimAccountsController({
    state, signal: lifetime.signal, isVisible: () => visible, rerender: () => {}, focus: () => {},
    showCountdown: (value) => clocks.push(value), onMembership: () => {},
    onPaid: (account) => options.onPaid?.(account, state.panel.order),
    request: async (path, options = {}) => {
      calls.push([path, options.method ?? "GET", options]);
      return handler(path, options, order);
    },
    now: () => time,
    setTimer: (callback, delay) => {
      timers.set(++id, { callback, due: time + delay });
      return id;
    },
    clearTimer: (timer) => timers.delete(timer),
  });
  return {
    ctl, state, calls, timers, lifetime, clocks,
    show(value) { visible = value; ctl.visibilityChanged(); },
    async advance(ms) {
      time += ms;
      for (const [timer, { callback, due }] of [...timers]) {
        if (due > time || !timers.delete(timer)) continue;
        callback();
      }
      await flush();
    },
  };
}

test("defaults to the account's exact two-decimal debt and submits once with account ID", async () => {
  const view = makeController((path, options, order) => ({
    order: options.method === "POST" ? order("waiting", PAYMENT) : null,
  }));
  await view.ctl.open(ACCOUNT);
  assert.equal(view.state.panel.amount, "10.18");
  assert.deepEqual(view.calls.map(([path, method]) => [path, method]), [[PATH, "GET"]]);
  await Promise.all([view.ctl.submit(), view.ctl.submit()]);
  assert.equal(view.calls.length, 2);
  assert.deepEqual(view.calls[1].slice(0, 2), [PATH, "POST"]);
  assert.deepEqual(view.calls[1][2].body, { amountFen: 1018 });
  assert.equal(view.state.panel.order.payment, PAYMENT);
  assert.ok(view.clocks.length > 0);
  assert.equal(parseRechargeAmount("500.00"), 50_000);
  assert.equal(parseRechargeAmount("10,18"), 1018);
  for (const invalid of ["0.99", "10.189", "500.01", "1e2"]) assert.equal(parseRechargeAmount(invalid), null);
  view.lifetime.abort();
});

test("opening an unfinished order checks automatically and only then shows a payment link", async () => {
  let resolveCheck;
  const pending = new Promise((resolve) => { resolveCheck = resolve; });
  const view = makeController((path, options, order) => path.endsWith("/check")
    ? pending.then(() => ({ order: order("waiting", PAYMENT) }))
    : ({ order: order("waiting") }));
  await view.ctl.open(ACCOUNT);
  assert.deepEqual(view.calls.map(([path, method]) => [path, method]), [
    [PATH, "GET"], [PATH + "/" + ORDER + "/check", "POST"],
  ]);
  assert.equal(view.state.panel.order.payment, null);
  resolveCheck();
  await flush();
  assert.equal(view.state.panel.order.payment, PAYMENT);
  view.lifetime.abort();
});

test("hiding the page aborts checks, clears both timers and resumes only when visible", async () => {
  let first = true;
  let signal;
  const view = makeController((path, options, order) => {
    if (path === PATH) return { order: order("waiting") };
    if (first) {
      first = false;
      signal = options.signal;
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    }
    return { order: order("waiting", PAYMENT) };
  });
  await view.ctl.open(ACCOUNT);
  assert.equal(view.calls.length, 2);
  view.show(false);
  assert.ok(signal.aborted);
  assert.equal(view.timers.size, 0);
  await view.advance(30_000);
  assert.equal(view.calls.length, 2);

  view.show(true);
  await flush();
  assert.equal(view.calls.length, 3);
  assert.equal(view.timers.size, 2);
  view.show(false);
  await view.advance(30_000);
  assert.equal(view.calls.length, 3);
  assert.equal(view.timers.size, 0);
  view.ctl.close();
  view.show(true);
  assert.equal(view.calls.length, 3);
});

test("shows successful payment immediately and refreshes only the paid account", async () => {
  const refreshed = [];
  let checked = 0;
  const view = makeController((path, options, order) => {
    if (path === PATH) return { order: order("checking") };
    checked++;
    return { order: order(checked === 1 ? "processing" : "paid") };
  }, { onPaid: (id, paid) => refreshed.push([id, paid.state]) });
  await view.ctl.open(ACCOUNT);
  await flush();
  assert.equal(view.state.panel.order.state, "processing");
  await view.advance(5000);
  assert.equal(view.state.panel.order.state, "paid");
  assert.deepEqual(refreshed, [[ACCOUNT, "paid"]]);
  assert.equal(view.timers.size, 0);
  await view.advance(30_000);
  assert.equal(checked, 2);
});

test("after success the actual SIM controller requests only the paying account's cards", async () => {
  const state = createSimCardState();
  state.accounts.rows = [ROW];
  const scope = new AbortController();
  const accountRequests = [];
  const refreshedCards = [];
  const matchingCard = "898604A0192090090001";
  const otherCard = "898604A0192090090002";
  const supplied = new Promise((resolve) => {
    const controller = createSimCardController({
      simState: state, scope, isActive: () => true, isSimTab: () => true,
      rerender: () => {}, focus: () => {},
      request: async (path, options = {}) => {
        if (path === PATH) return { order: { id: ORDER, state: "processing", accountId: ACCOUNT, expiresAt: Date.now() + 10000 } };
        if (path.endsWith("/check")) return { order: { id: ORDER, state: "paid", accountId: ACCOUNT } };
        if (path === "/sim/accounts?accountId=" + ACCOUNT) {
          accountRequests.push(path);
          return { items: [ROW], pending: false };
        }
        if (path.startsWith("/sim/cards?")) {
          const ids = path.endsWith("&accountId=" + ACCOUNT) ? [matchingCard] : [matchingCard, otherCard];
          return { total: ids.length, items: ids.map((iccid) => ({ iccid })) };
        }
        if (path === "/sim/refresh") {
          refreshedCards.push(options.body.iccid);
          assert.equal(state.accounts.panel.order.state, "paid");
          resolve();
          return { errors: {} };
        }
        assert.fail(path);
      },
    });
    void controller.accounts.open(ACCOUNT);
  });
  await supplied;
  await flush();
  assert.deepEqual(refreshedCards, [matchingCard]);
  assert.ok(accountRequests.length > 0);
  scope.abort();
});

test("only processing keeps an expired order from blocking a new one", () => {
  for (const state of ["waiting", "checking", "attention", "creating"]) {
    assert.equal(canCreateRecharge({ state, expiresAt: 1000 }, 999), false);
    assert.equal(canCreateRecharge({ state, expiresAt: 1000 }, 1000), true);
  }
  assert.equal(canCreateRecharge({ state: "processing", expiresAt: 1 }, 999), false);
});

test("account summary and payment instructions render in all three languages", () => {
  const state = createSimAccountsState();
  state.rows = [ROW];
  state.panel = {
    account: ROW, amount: "10.18", busy: false, error: null,
    order: { state: "waiting", amountFen: 1018, expiresAt: Date.now() + 50_000, payment: PAYMENT },
  };
  for (const lang of ["zh", "en", "fr"]) {
    const t = (key, values) => translateAppFeedback(lang, key, values);
    const html = renderSimAccounts({ state, t, escapeHtml: (value) => String(value), errorCopy: () => "" });
    assert.ok(html.includes(t("simAccountArrears")));
    assert.ok(html.includes(t("simRechargeScan")));
    assert.ok(html.includes(t("simRechargeOpenPayment")));
    assert.match(html, /¥10\.18/);
    assert.match(html, /data:image\/svg\+xml;base64,PHN2Zy8\+/);
    assert.doesNotMatch(html, /\biframe\b|\bpreload\b/);
  }
});

test("routes only the permitted methods for account billing and removes the old card routes", () => {
  const check = PATH + "/" + ORDER + "/check";
  for (const [path, method] of [
    ["/sim/accounts", "GET"], [PATH, "GET"], [PATH, "POST"], [check, "POST"],
  ]) {
    assert.doesNotThrow(() => assertHonnmonoAdminRequest(path, method));
    assert.equal(mapHonnmonoAdminPath(path, method), "/internal/admin" + path);
    assert.equal(isMainAccessRoute(path, method), false);
    assert.equal(maxRequestBytesFor("/internal/admin" + path), MAX_REQUEST_JSON_BYTES);
  }
  for (const [path, method] of [
    ["/sim/recharge/orders", "POST"], ["/sim/recharge/batch-file", "POST"],
    ["/sim/recharge/orders?iccid=898604A0192090090001", "GET"],
    ["/sim/accounts", "POST"], [check, "GET"], [PATH, "DELETE"],
    ["/sim/accounts/1%2Fbad/recharge", "POST"],
  ]) {
    assert.throws(() => assertHonnmonoAdminRequest(path, method));
    assert.equal(mapHonnmonoAdminPath(path, method), "");
  }
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/internal/admin" + PATH)), true);
  assert.equal(isAllowedHonnmonoUpstream(new URL("https://app-api.honnmono.top/aaaaaaaaaaaaaa" + PATH)), false);
});
