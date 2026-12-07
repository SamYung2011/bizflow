import { canCreateRecharge, rechargeCountdown, rechargeMoney, rechargeRetryMinutes } from "./app-feedback-sim-accounts.js";

const ORDER_COPY = {
  creating: "simRechargeChecking",
  checking: "simRechargeChecking",
  waiting: "simRechargeWaiting",
  processing: "simRechargeProcessing",
  attention: "simRechargeAttention",
  paid: "simRechargePaid",
  failed: "simRechargeFailed",
  expired: "simRechargeExpired",
};

export function renderSimAccounts({ state, t, escapeHtml, errorCopy }) {
  const text = (key, args) => escapeHtml(t(key, args));
  const panel = state.panel;
  const order = panel?.order;
  const payment = order?.payment;
  const orderCopy = order?.recheckTomorrow ? "simRechargeNextDay" : ORDER_COPY[order?.state];
  const status = order?.state === "unknown"
    ? text("simRechargeUnknown", { minutes: rechargeRetryMinutes(panel.retryAt) })
    : text(orderCopy ?? "simRechargeChecking");
  const form = panel && canCreateRecharge(order) ? `
    <form class="app-feedback-sim-recharge-form" data-sim-account-pay novalidate>
      <label class="app-feedback-sim-field">${text("simRechargeAmount")}
        <input class="app-feedback-control" type="text" maxlength="18" inputmode="decimal"
          data-sim-recharge-amount value="${escapeHtml(panel.amount)}"${panel.busy ? " disabled" : ""}>
      </label>
      <button type="submit" class="app-feedback-button app-feedback-button--primary"${panel.busy ? " disabled" : ""}>
        ${text(panel.busy ? "simRechargeChecking" : "simRechargePay")}
      </button>
    </form>` : "";
  const checkout = payment ? `<div class="app-feedback-sim-account-checkout">
      <span class="app-feedback-sim-account-scan">${text("simRechargeScan")}</span>
      <img class="app-feedback-sim-account-qr" src="data:image/svg+xml;base64,${escapeHtml(payment.qrSvg)}" alt="${text("simRechargeScan")}">
      <a class="app-feedback-button app-feedback-button--primary app-feedback-sim-account-mobile"
        href="${escapeHtml(payment.url)}" target="_blank" rel="noopener noreferrer">${text("simRechargeOpenPayment")}</a>
      <div class="app-feedback-sim-account-expiry">${text("simRechargeExpires")}
        <time data-sim-recharge-clock>${rechargeCountdown(order.expiresAt)}</time>
      </div>
    </div>` : "";
  const rows = state.rows.map((row) => `<tr>
    <th scope="row">…${escapeHtml(row.tail)}</th><td>${escapeHtml(row.cardCount)}</td>
    <td>${escapeHtml(row.stoppedCount)}</td><td class="app-feedback-sim-account-arrears">
      ${row.arrearsFen == null ? "—" : "¥" + escapeHtml(rechargeMoney(row.arrearsFen))}</td>
    <td><button class="app-feedback-button app-feedback-button--primary" type="button"
      data-sim-account-open="${escapeHtml(row.id)}">${text("simRecharge")}</button></td>
  </tr>`).join("");
  return `<section class="app-feedback-card app-feedback-sim-accounts" aria-label="${text("simAccounts")}">
    <h2 class="app-feedback-sim-card-title">${text("simAccounts")}</h2>
    ${rows ? `<div class="app-feedback-table-shell">
      <table class="app-feedback-table app-feedback-sim-account-table">
        <thead><tr><th scope="col">${text("simAccountTail")}</th><th scope="col">${text("simAccountCards")}</th>
          <th scope="col">${text("simAccountStopped")}</th><th scope="col">${text("simAccountArrears")}</th>
          <th scope="col">${text("actions")}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
      : `<p class="app-feedback-sim-hint">${text(state.loading ? "simAccountsLoading" : "simAccountsEmpty")}</p>`}
    ${state.unmapped > 0 ? `<p class="app-feedback-sim-hint">${text("simAccountsUnmapped", { count: state.unmapped })}</p>` : ""}
    ${state.listError ? `<p role="alert" class="app-feedback-alert">${escapeHtml(errorCopy(state.listError))}</p>` : ""}
    ${panel ? `<section class="app-feedback-sim-account-panel" aria-label="${text("simRechargeTitle", { tail: panel.account.tail })}">
      <div class="app-feedback-sim-account-panel-header">
        <h3>${text("simRechargeTitle", { tail: panel.account.tail })}</h3>
        <button type="button" class="app-feedback-button" data-sim-account-close>${text("close")}</button>
      </div>
      ${form}
      ${order ? `<p class="app-feedback-sim-account-status${order.state === "paid" ? " is-paid" : ""}" role="status">
        ${status} · ¥${escapeHtml(rechargeMoney(order.amountFen))}
      </p>` : ""}
      ${checkout}
      ${panel.error ? `<p class="app-feedback-alert" role="alert">${escapeHtml(errorCopy(panel.error))}</p>` : ""}
    </section>` : ""}
  </section>`;
}
