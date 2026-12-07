import { HonnmonoAdminError, safeHttpUrl } from "./app-feedback-api.js";

const CMP_BATCH_RECHARGE = "https://cmp.cmaiot.cn/#/shortcutMenu/payment/batchPay";
const CARD_ID = /^[0-9A-Z]{19,20}$/;
const MAX_BATCH = 20_000;
const OPEN_ORDER_STATES = new Set(["creating", "checking", "waiting", "processing", "attention"]);
const STATUS_COPY = {
  creating: "simRechargeStateCreating",
  checking: "simRechargeStateChecking",
  waiting: "simRechargeStateWaiting",
  processing: "simRechargeStateProcessing",
  paid: "simRechargeStatePaid",
  failed: "simRechargeStateFailed",
  attention: "simRechargeStateAttention",
  unknown: "simRechargeStateUnknown",
  expired: "simRechargeStateExpired",
};

export function rechargeAmount(value, { batch = false } = {}) {
  const match = String(value ?? "").trim().match(batch ? /^([1-9]\d{0,2})$/ : /^([1-9]\d{0,2})(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const fen = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (fen < 100 || fen > 50_000) return null;
  return batch ? fen / 100 : fen;
}

export function createSimRechargeState() {
  return {
    mode: "",
    iccid: "",
    msisdn: "",
    amount: "",
    selected: new Set(),
    order: null,
    file: null,
    busy: false,
    error: null,
  };
}

function downloadBatch(file) {
  const bytes = Uint8Array.from(atob(file.content), (character) => character.charCodeAt(0));
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function createSimRechargeController({
  state, request, signal, isActive, isSimTab, rerender, focus, visibleCards,
  download = downloadBatch,
}) {
  const current = () => isActive() && !signal.aborted;
  const paint = () => { if (current() && isSimTab()) rerender(); };

  function open(mode, iccid = "", msisdn = "") {
    Object.assign(state, createSimRechargeState(), { mode, iccid, msisdn });
    paint();
    focus("[data-sim-recharge-amount]");
  }

  async function perform(task) {
    if (state.busy || !current() || !isSimTab()) return;
    state.busy = true;
    state.error = null;
    paint();
    try {
      await task();
    } catch (error) {
      if (current()) state.error = error;
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function openSingle(rawIccid, msisdn) {
    const iccid = String(rawIccid ?? "").toUpperCase();
    if (state.busy || !CARD_ID.test(iccid)) return;
    open("single", iccid, msisdn);
    await perform(async () => {
      const params = new URLSearchParams({ iccid });
      const result = await request(`/sim/recharge/orders?${params}`, { signal });
      if (current()) state.order = result.order;
    });
  }

  function openBatch() {
    if (!state.busy) {
      if (state.mode === "batch") focus("[data-sim-recharge-amount]");
      else open("batch");
    }
  }

  function choose(iccid, checked) {
    if (state.mode !== "batch" || state.busy || !CARD_ID.test(iccid)) return;
    if (checked) state.selected.add(iccid);
    else state.selected.delete(iccid);
    state.file = null;
    paint();
  }

  function selectPage() {
    if (state.mode !== "batch" || state.busy) return;
    for (const row of visibleCards()) {
      if (CARD_ID.test(row.iccid) && /^\d{1,13}$/.test(row.msisdn)) state.selected.add(row.iccid);
    }
    state.file = null;
    paint();
  }

  function setAmount(value) {
    state.amount = String(value ?? "").slice(0, 7);
    state.file = null;
    return state.amount;
  }

  async function submit() {
    if (!state.mode || state.busy) return;
    const batch = state.mode === "batch";
    const amount = rechargeAmount(state.amount, { batch });
    if (amount == null || (batch && (!state.selected.size || state.selected.size > MAX_BATCH))) {
      state.error = new HonnmonoAdminError(amount == null ? "simRechargeInvalidAmount" : "simRechargeInvalidSelection");
      paint();
      return;
    }
    if (!batch && OPEN_ORDER_STATES.has(state.order?.state)) return;
    await perform(async () => {
      if (batch) {
        const file = await request("/sim/recharge/batch-file", {
          method: "POST", signal, body: { iccids: [...state.selected], amountYuan: amount },
        });
        if (!current() || !isSimTab()) return;
        if (file.count !== state.selected.size || file.amountYuan !== amount ||
            typeof file.content !== "string" || !file.content.startsWith("UEsDB")) {
          throw new HonnmonoAdminError("responseError");
        }
        download(file);
        state.file = { count: file.count, total: file.count * file.amountYuan };
        return;
      }
      const result = await request("/sim/recharge/orders", {
        method: "POST", signal, body: { iccid: state.iccid, amountFen: amount },
      });
      if (current()) state.order = result.order;
    });
  }

  async function check() {
    if (!state.order?.id) return;
    await perform(async () => {
      const result = await request(`/sim/recharge/orders/${state.order.id}/check`, {
        method: "POST", signal,
      });
      if (current()) state.order = result.order;
    });
  }

  return {
    openSingle, openBatch, choose, selectPage, setAmount, submit, check,
    close: () => { if (!state.busy) open(""); },
  };
}

export function renderSimRecharge(state, { t, escapeHtml, errorCopy, formatTime }) {
  if (!state.mode) return "";
  const x = (key, values) => escapeHtml(t(key, values));
  const batch = state.mode === "batch";
  const order = state.order;
  const disabled = state.busy ? " disabled" : "";
  const openOrder = OPEN_ORDER_STATES.has(order?.state);
  const paymentUrl = order?.state === "waiting" ? safeHttpUrl(order.paymentUrl) : "";
  const orderDetails = order ? `<div class="app-feedback-sim-batch-result" role="status">
    <p>${x("simRechargeOrderStatus", {
      state: t(STATUS_COPY[order.state] ?? "simRechargeStateUnknown"),
      amount: (Number(order.amountFen) / 100).toFixed(2),
    })}</p>
    ${order.orderNo ? `<p>${x("simRechargeOrderNumber", { order: order.orderNo })}</p>` : ""}
    ${paymentUrl ? `<a class="app-feedback-button app-feedback-button--primary"
      href="${escapeHtml(paymentUrl)}" target="_blank" rel="noopener noreferrer">${x("simRechargePay")}</a>
      <p class="app-feedback-sim-hint">${x("simRechargeExpiry", { time: formatTime(order.expiresAt) })}</p>` : ""}
    ${order.orderNo || order.state === "creating" ? `<button type="button" class="app-feedback-button" data-sim-recharge-action="check"${disabled}>${x("simRechargeCheck")}</button>` : ""}
  </div>` : "";
  return `<section class="app-feedback-sim-recharge-panel" aria-label="${x(batch ? "simRechargeBatch" : "simRecharge")}">
    <h3>${x(batch ? "simRechargeBatch" : "simRecharge")}</h3>
    ${batch
      ? `<p>${x("simRechargeBatchSelection", { count: state.selected.size })}</p>
         <p class="app-feedback-sim-hint">${x("simRechargeBatchHelp")}</p>
         <div class="app-feedback-sim-recharge">
           <button type="button" class="app-feedback-button" data-sim-recharge-action="page"${disabled}>${x("simRechargeSelectPage")}</button>
           <a class="app-feedback-button" target="_blank" rel="noopener noreferrer" href="${CMP_BATCH_RECHARGE}">${x("simRechargeOpenBatch")}</a>
         </div>`
      : `<p>${x("simRechargeCard", { number: state.msisdn || state.iccid })}</p>${orderDetails}`}
    ${!batch && openOrder ? "" : `<form class="app-feedback-sim-recharge" data-sim-recharge-form novalidate>
      <label class="app-feedback-sim-field">
        ${x("simRechargeAmount")}
        <input class="app-feedback-control" type="text" maxlength="7" inputmode="${batch ? "numeric" : "decimal"}"
          value="${escapeHtml(state.amount)}" data-sim-recharge-amount${disabled}>
      </label>
      <button type="submit" class="app-feedback-button app-feedback-button--primary"${state.busy || (batch && !state.selected.size) ? " disabled" : ""}>
        ${x(batch ? "simRechargeDownload" : "simRechargeCreate")}
      </button>
    </form>`}
    ${state.file ? `<p role="status">${x("simRechargeFileReady", state.file)}</p>` : ""}
    ${state.error ? `<p class="app-feedback-alert" role="alert">${escapeHtml(errorCopy(state.error))}</p>` : ""}
    <button type="button" class="app-feedback-button" data-sim-recharge-action="close"${disabled}>${x("cancel")}</button>
  </section>`;
}
