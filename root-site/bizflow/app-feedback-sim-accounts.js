import { HonnmonoAdminError } from "./app-feedback-api.js";

const CHECK_RETRY_MS = 15_000;
const MINUTE_MS = 60_000;

export function rechargeMoney(fen) {
  return Number.isSafeInteger(fen) ? (fen / 100).toFixed(2) : "";
}

export function parseRechargeAmount(value) {
  const match = String(value ?? "").trim().match(/^([1-9]\d{0,2})(?:[.,](\d{1,2}))?$/);
  if (!match) return null;
  const fen = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return fen <= 50_000 ? fen : null;
}

export function rechargeCountdown(expiresAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
}

export function rechargeRetryMinutes(retryAt, now = Date.now()) {
  return Math.max(0, Math.ceil((retryAt - now) / MINUTE_MS));
}

export function canCreateRecharge(order) {
  return !order || order.state === "expired" || order.state === "failed";
}

export function createSimAccountsState() {
  return { rows: [], unmapped: 0, loading: false, listError: null, pending: false, panel: null };
}

export function createSimAccountsController({
  state, request, signal, isVisible, rerender, focus, showCountdown, onMembership, onPaid,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let orderTimer = null;
  let clockTimer = null;
  let checkRequest = null;
  let listRequest = null;

  const visible = () => !signal.aborted && isVisible();
  const repaint = () => { if (visible()) rerender(); };
  const samePanel = (panel) => !signal.aborted && state.panel === panel;
  const accountPath = (panel) => "/sim/accounts/" + panel.account.id + "/recharge";

  function stopTimers() {
    if (orderTimer != null) clearTimer(orderTimer);
    if (clockTimer != null) clearTimer(clockTimer);
    orderTimer = clockTimer = null;
  }

  function stopChecking() {
    stopTimers();
    checkRequest?.abort();
    checkRequest = null;
  }

  function pause() {
    stopChecking();
    listRequest?.abort();
    listRequest = null;
    state.loading = false;
  }

  function armClock(order) {
    if (!order.payment || !visible()) return;
    const remaining = order.expiresAt - now();
    showCountdown(rechargeCountdown(order.expiresAt, now()));
    if (remaining > 0) clockTimer = setTimer(() => armClock(order), Math.min(1000, remaining));
  }

  function schedule(checkDelay) {
    stopTimers();
    const panel = state.panel;
    if (!visible() || !panel?.order || panel.busy) return;
    if (panel.retryAt != null) {
      const remaining = Math.max(0, panel.retryAt - now());
      const untilNextMinute = remaining > 0 ? (remaining % MINUTE_MS || MINUTE_MS) : 0;
      orderTimer = setTimer(() => {
        if (!visible() || !samePanel(panel)) return;
        if (panel.retryAt <= now()) {
          void readOpenOrder(panel);
        } else {
          repaint();
          schedule();
        }
      }, untilNextMinute);
    } else if (panel.order.pollInMs != null) {
      armClock(panel.order);
      orderTimer = setTimer(() => { void check(); }, checkDelay ?? panel.order.pollInMs);
    }
  }

  function applyOrder(panel, order) {
    const previous = panel.order;
    panel.order = order;
    panel.retryAt = order?.retryInMs == null ? null : now() + order.retryInMs;
    if (previous?.state !== order?.state || previous?.id !== order?.id ||
        previous?.recheckTomorrow !== order?.recheckTomorrow ||
        previous?.payment?.url !== order?.payment?.url) repaint();
    if (order?.state === "paid" && previous?.state !== "paid") void onPaid(panel.account.id);
  }

  async function check() {
    const panel = state.panel;
    const order = panel?.order;
    if (!visible() || order?.pollInMs == null || checkRequest || panel.busy) return;
    const controller = new AbortController();
    let checkDelay;
    checkRequest = controller;
    stopTimers();
    armClock(order);
    try {
      const result = await request(accountPath(panel) + "/" + order.id + "/check", {
        method: "POST", signal: controller.signal,
      });
      if (!controller.signal.aborted && samePanel(panel)) applyOrder(panel, result.order);
    } catch (error) {
      if (!controller.signal.aborted && samePanel(panel)) {
        if ([401, 403, 404].includes(error?.status)) {
          panel.error = error;
          applyOrder(panel, null);
        } else {
          checkDelay = CHECK_RETRY_MS;
        }
      }
    } finally {
      if (checkRequest === controller) {
        checkRequest = null;
        schedule(checkDelay);
      }
    }
  }

  async function load({ accountId = "" } = {}) {
    if (!visible() || listRequest) return;
    const path = accountId ? "/sim/accounts?" + new URLSearchParams({ accountId }) : "/sim/accounts";
    const controller = new AbortController();
    listRequest = controller;
    state.loading = true;
    state.listError = null;
    let membershipChanged = false;
    repaint();
    try {
      do {
        const result = await request(path, { signal: controller.signal });
        if (!visible() || controller.signal.aborted) return;
        if (!Array.isArray(result?.items)) throw new HonnmonoAdminError("responseError");
        if (!accountId) {
          membershipChanged ||= state.pending || result.pending || state.rows.length !== result.items.length;
          state.pending = result.pending;
        }
        state.rows = result.items;
        state.unmapped = result.unmapped ?? 0;
        repaint();
      } while (!accountId && state.pending && visible());
    } catch (error) {
      if (!controller.signal.aborted) state.listError = error;
    } finally {
      if (listRequest === controller) {
        listRequest = null;
        state.loading = false;
        repaint();
        if (membershipChanged && visible()) void onMembership();
      }
    }
  }

  function resumeOrder() {
    if (state.panel?.order?.pollInMs != null) void check();
    else schedule();
  }

  async function readOpenOrder(panel) {
    panel.busy = true;
    panel.error = null;
    let loaded = false;
    repaint();
    try {
      const result = await request(accountPath(panel), { signal });
      if (samePanel(panel)) {
        applyOrder(panel, result.order);
        loaded = true;
      }
    } catch (error) {
      if (samePanel(panel)) panel.error = error;
    } finally {
      if (samePanel(panel)) {
        panel.busy = false;
        repaint();
        if (loaded) resumeOrder();
        if (!panel.order && visible()) focus("[data-sim-recharge-amount]");
      }
    }
  }

  function open(accountId) {
    const account = state.rows.find((row) => row.id === accountId);
    if (!account || !visible() || state.panel?.busy) return;
    stopChecking();
    const amount = account.arrearsFen > 0 ? rechargeMoney(Math.min(50_000, Math.max(100, account.arrearsFen))) : "";
    state.panel = { account, amount, busy: false, order: null, error: null, retryAt: null };
    return readOpenOrder(state.panel);
  }

  async function submit() {
    const panel = state.panel;
    if (!panel || panel.busy || !canCreateRecharge(panel.order) || !visible()) return;
    const amountFen = parseRechargeAmount(panel.amount);
    if (amountFen == null) {
      panel.error = new HonnmonoAdminError("simRechargeInvalidAmount");
      repaint();
      return;
    }
    stopChecking();
    panel.busy = true;
    panel.error = null;
    repaint();
    try {
      const result = await request(accountPath(panel), { method: "POST", signal, body: { amountFen } });
      if (samePanel(panel)) applyOrder(panel, result.order);
    } catch (error) {
      if (samePanel(panel)) panel.error = error;
    } finally {
      if (samePanel(panel)) {
        panel.busy = false;
        repaint();
        schedule();
      }
    }
  }

  signal.addEventListener("abort", pause, { once: true });
  return {
    load, open, submit,
    setAmount(value) { if (state.panel) state.panel.amount = value; },
    close() {
      stopChecking();
      state.panel = null;
      repaint();
    },
    visibilityChanged() {
      if (!visible()) return pause();
      repaint();
      if (state.pending || !state.rows.length) void load();
      resumeOrder();
    },
  };
}
