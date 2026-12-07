import { HonnmonoAdminError } from "./app-feedback-api.js";

const openStates = new Set(["pending", "unknown"]);
const statusKeys = {
  pending: "simActivationPending",
  unknown: "simActivationUnknown",
  active: "simActivationActive",
  failed: "simActivationFailed",
};

export function createSimActivationState() {
  return { panel: null, busy: false };
}

export function simActivationAction(row) {
  if (openStates.has(row?.activationState)) return "simActivationCheck";
  return row?.canActivate ? "simActivate" : "";
}

export function createSimActivationController({
  state, request, findCard, updateCard, signal, isActive, canOpen, rerender, focus,
}) {
  async function run(method) {
    const panel = state.panel;
    if (!panel || state.busy || !isActive() || signal.aborted) return;
    state.busy = true;
    panel.error = null;
    rerender();
    try {
      const result = await request("/sim/cards/" + panel.iccid + "/activation", {
        method, signal, ...(method === "POST" ? { body: {} } : {}),
      });
      if (!isActive() || state.panel !== panel || signal.aborted) return;
      if (result?.card?.iccid !== panel.iccid || (result.state !== null && !Object.hasOwn(statusKeys, result.state))) {
        throw new HonnmonoAdminError("responseError");
      }
      panel.stage = result.state ?? "confirm";
      panel.canRetry = result.canRetry === true;
      updateCard(result.card, result.lifecycle);
    } catch (error) {
      if (state.panel === panel && !signal.aborted) {
        panel.error = error;
        if (method === "POST" && ["networkError", "upstreamError", "responseError"].includes(error?.code)) {
          panel.stage = "unknown";
          panel.canRetry = false;
        }
      }
    } finally {
      if (state.panel === panel) {
        state.busy = false;
        if (isActive() && !signal.aborted) rerender();
      }
    }
  }

  function open(iccid) {
    if (!canOpen() || state.busy) return;
    const row = findCard(iccid);
    if (!row || !simActivationAction(row)) return;
    const stage = openStates.has(row.activationState) ? row.activationState : "confirm";
    state.panel = { iccid, number: row.msisdn || iccid, stage, canRetry: false, error: null };
    rerender();
    focus("[data-sim-activation-close]");
    if (openStates.has(stage)) return run("GET");
  }

  function confirm() {
    const panel = state.panel;
    if (panel?.stage === "confirm" || (panel?.stage === "unknown" && panel.canRetry)) {
      return run("POST");
    }
  }

  function check() {
    if (openStates.has(state.panel?.stage)) return run("GET");
  }

  function close() {
    if (state.busy) return;
    state.panel = null;
    rerender();
  }

  return { open, confirm, check, close };
}

export function renderSimActivation(state, { t, escapeHtml, errorCopy }) {
  const { panel, busy } = state;
  if (!panel) return "";
  const text = (key, values) => escapeHtml(t(key, values));
  const disabled = busy ? " disabled" : "";
  const maySubmit = panel.stage === "confirm" || (panel.stage === "unknown" && panel.canRetry);
  return `<section class="app-feedback-device-binding app-feedback-sim-section" aria-label="${text("simActivationTitle")}">
    <strong>${text("simActivationCard", { number: panel.number })}</strong>
    ${panel.stage !== "confirm" ? `<p role="status">${text(statusKeys[panel.stage])}</p>` : ""}
    ${panel.error ? `<p class="app-feedback-alert" role="alert">${escapeHtml(errorCopy(panel.error))}</p>` : ""}
    <div class="app-feedback-toolbar">
      ${maySubmit ? `<button type="button" class="app-feedback-button app-feedback-button--primary" data-sim-activation-confirm${disabled}>${text(busy ? "simActivationSubmitting" : "simActivationConfirm")}</button>` : ""}
      ${openStates.has(panel.stage) ? `<button type="button" class="app-feedback-button" data-sim-activation-check${disabled}>${text("simActivationCheck")}</button>` : ""}
      <button type="button" class="app-feedback-button" data-sim-activation-close${disabled}>${text(panel.stage === "confirm" ? "cancel" : "close")}</button>
    </div>
  </section>`;
}
