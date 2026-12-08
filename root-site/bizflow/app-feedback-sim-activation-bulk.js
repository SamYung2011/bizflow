import {
  isSimActivationOpen,
  isUnconfirmedActivationError,
  requestSimActivation,
  simActivationAction,
  simActivationStatusKey,
} from "./app-feedback-sim-activation.js";

const MAX_IN_FLIGHT = 3;
const statusCopy = {
  queued: "simBulkActivationQueued",
  skipped: "simBulkActivationSkipped",
};

export function createSimBulkActivationState() {
  return { selected: new Set(), panel: null, results: [], busy: "" };
}

export function canSelectSimForActivation(row) {
  return Boolean(row?.iccid) && simActivationAction(row) === "simActivate";
}

export function simBulkActivationSelection(state, rows) {
  const selectable = rows.filter(canSelectSimForActivation);
  const selected = selectable.filter((row) => state.selected.has(row.iccid));
  return { selectable, selected };
}

function cardForPanel(row, stage) {
  return { iccid: row.iccid, number: row.msisdn || row.iccid, stage, error: null };
}

function stopAfter(error) {
  return [401, 403, 429, 503].includes(error?.status) ||
    error?.code === "onelink_activation_not_subscribed";
}

export function createSimBulkActivationController({
  state, request, getRows, updateCard, signal, isActive, canOpen, rerender, focus,
}) {
  function clearSelection() {
    state.selected.clear();
    if (state.panel?.confirm) state.panel = null;
  }

  function pruneSelection() {
    state.selected = new Set(simBulkActivationSelection(state, getRows()).selected.map((row) => row.iccid));
  }

  function toggle(iccid, checked) {
    if (!canOpen() || state.panel || !getRows().some((row) => row?.iccid === iccid && canSelectSimForActivation(row))) return;
    if (checked) state.selected.add(iccid);
    else state.selected.delete(iccid);
    rerender();
    focus(`[data-sim-bulk-select-card="${iccid}"]`);
  }

  function selectPage(checked) {
    if (!canOpen() || state.panel) return;
    state.selected = new Set(checked ? getRows().filter(canSelectSimForActivation).map((row) => row.iccid) : []);
    rerender();
    focus("[data-sim-bulk-select-page]");
  }

  function show(cards, confirm) {
    state.panel = { cards, confirm };
    rerender();
    focus('[data-sim-bulk-activation-action="close"]');
  }

  function open() {
    if (!canOpen() || state.panel) return;
    const { selected } = simBulkActivationSelection(state, getRows());
    if (selected.length) show(selected.map((row) => cardForPanel(row, "queued")), true);
  }

  function view() {
    if (!canOpen() || state.panel) return;
    if (!state.results.length) {
      state.results = getRows().filter((row) => row?.iccid && isSimActivationOpen(row.activationState))
        .map((row) => cardForPanel(row, row.activationState));
    }
    if (state.results.length) show(state.results, false);
  }

  async function run(cards, method) {
    state.busy = method;
    rerender();
    const current = () => isActive() && !signal.aborted;
    async function update(item) {
      item.error = null;
      try {
        const result = await requestSimActivation(request, item.iccid, method, signal);
        if (!current()) return false;
        if (result.state !== null) item.stage = result.state;
        updateCard(result.card, result.lifecycle);
        return true;
      } catch (error) {
        if (!current()) return false;
        item.error = error;
        if (method === "POST") item.stage = isUnconfirmedActivationError(error) ? "unknown" : "failed";
        return !stopAfter(error);
      }
    }

    try {
      for (let offset = 0; offset < cards.length && current(); offset += MAX_IN_FLIGHT) {
        const entries = cards.slice(offset, offset + MAX_IN_FLIGHT);
        const outcomes = await Promise.all(entries.map(update));
        if (current()) rerender();
        if (outcomes.includes(false)) break;
      }
      if (method === "POST") {
        for (const item of cards) if (item.stage === "queued") item.stage = "skipped";
      }
    } finally {
      state.busy = "";
      if (current()) rerender();
    }
  }

  function confirm() {
    if (!canOpen() || !state.panel?.confirm) return;
    const available = new Set(getRows().filter(canSelectSimForActivation).map((row) => row.iccid));
    const cards = state.panel.cards;
    for (const card of cards) if (!available.has(card.iccid)) card.stage = "skipped";
    state.selected.clear();
    state.panel.confirm = false;
    state.results = cards;
    return run(cards.filter((card) => card.stage === "queued"), "POST");
  }

  function check() {
    if (!canOpen() || !state.panel || state.panel.confirm) return;
    const pending = state.panel.cards.filter((card) => isSimActivationOpen(card.stage));
    if (pending.length) return run(pending, "GET");
  }

  function close() {
    if (state.busy) return;
    const confirm = state.panel?.confirm;
    state.panel = null;
    rerender();
    focus(`[data-sim-bulk-activation-action="${confirm ? "open" : "view"}"]`);
  }

  return { clearSelection, pruneSelection, toggle, selectPage, open, view, confirm, check, close };
}

export function renderSimBulkActivation(state, { t, escapeHtml, errorCopy, blocked }) {
  const { panel, busy } = state;
  if (!panel) return "";
  const { cards, confirm } = panel;
  const text = (key, values) => escapeHtml(t(key, values));
  const incomplete = cards.some((card) => isSimActivationOpen(card.stage));
  return `<section class="app-feedback-device-binding app-feedback-sim-section" aria-label="${text("simBulkActivate")}">
    <strong>${confirm ? text("simBulkActivationConfirm", { count: cards.length }) : text("simBulkActivationResults")}</strong>
    ${busy ? `<p role="status">${text(busy === "POST" ? "simBulkActivationProgress" : "simBulkActivationChecking", {
      done: cards.filter((card) => card.stage !== "queued").length, total: cards.length,
    })}</p>` : ""}
    <div class="app-feedback-toolbar">
      ${confirm ? `<button type="button" class="app-feedback-button app-feedback-button--primary" data-sim-bulk-activation-action="confirm"${blocked ? " disabled" : ""}>${text("simActivationConfirm")}</button>` : ""}
      ${!confirm && incomplete ? `<button type="button" class="app-feedback-button" data-sim-bulk-activation-action="check"${blocked ? " disabled" : ""}>${text("simActivationCheck")}</button>` : ""}
      <button type="button" class="app-feedback-button" data-sim-bulk-activation-action="close"${busy ? " disabled" : ""}>${text(confirm ? "cancel" : "close")}</button>
    </div>
    ${confirm ? `<p>${cards.map((card) => escapeHtml(card.number)).join(", ")}</p>` : `<div class="app-feedback-table-shell">
      <table class="app-feedback-table">
        <thead><tr><th scope="col">${text("simMsisdn")}</th><th scope="col">${text("status")}</th></tr></thead>
        <tbody>${cards.map((card) => `<tr>
          <td>${escapeHtml(card.number)}</td>
          <td>${text(statusCopy[card.stage] || simActivationStatusKey(card.stage))}${card.error ? ` <span class="app-feedback-sim-row-error">${escapeHtml(errorCopy(card.error))}</span>` : ""}</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>`}
  </section>`;
}
