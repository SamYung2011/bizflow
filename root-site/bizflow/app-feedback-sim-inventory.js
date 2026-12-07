import { HonnmonoAdminError } from "./app-feedback-api.js";

export function createSimInventoryState() {
  return { syncing: false, syncError: null, result: null,
    pendingDelete: "", deleting: false, deleteError: null, deleted: "" };
}

export function createSimInventoryController({ state, request, signal, isActive, isSimTab,
  rerender, loadCards, clearLookup, resetPage, canManage = () => true, focusConfirm = () => {} }) {
  const current = () => isActive() && !signal.aborted;

  async function syncCards({ force = false } = {}) {
    if (state.syncing || state.deleting || state.pendingDelete || !canManage() || !current() || !isSimTab()) return;
    if (!force && state.syncError?.code === "onelink_group_not_subscribed") return;
    state.syncing = true;
    state.syncError = null;
    rerender();
    try {
      let first = true;
      do {
        const result = await request("/sim/cards/sync", {
          method: "POST", signal, body: { force: first && force },
        });
        if (typeof result?.done !== "boolean") throw new HonnmonoAdminError("responseError");
        first = false;
        if (!current()) return;
        const previous = state.result;
        state.result = result;
        if (!isSimTab()) break;
        if (!result.cached && (result.done || result.added !== previous?.added || result.updated !== previous?.updated)) {
          await loadCards();
        } else {
          rerender();
        }
        if (result.done) break;
      } while (current() && isSimTab());
    } catch (error) {
      if (current()) state.syncError = error;
    } finally {
      if (current()) { state.syncing = false; rerender(); }
    }
  }

  function beginDelete(iccid) {
    if (state.deleting || state.syncing || !canManage() || !current() || !isSimTab()
      || !/^[0-9A-Za-z]{19,20}$/.test(iccid)) return;
    state.pendingDelete = iccid.toUpperCase();
    state.deleteError = null;
    state.deleted = "";
    rerender();
    focusConfirm();
  }

  function cancelDelete() {
    if (state.deleting) return;
    state.pendingDelete = "";
    state.deleteError = null;
    rerender();
  }

  async function confirmDelete() {
    const iccid = state.pendingDelete;
    if (state.deleting || state.syncing || !iccid || !canManage() || !current() || !isSimTab()) return;
    state.deleting = true;
    state.deleteError = null;
    rerender();
    try {
      await request(`/sim/cards/${iccid}`, { method: "DELETE", signal });
      if (!current()) return;
      state.pendingDelete = "";
      state.deleted = iccid;
      clearLookup(iccid);
      resetPage();
      if (isSimTab()) await loadCards();
    } catch (error) {
      if (current()) state.deleteError = error;
    } finally {
      if (current()) { state.deleting = false; rerender(); }
    }
  }

  async function openCards() {
    await loadCards();
    if (current() && isSimTab()) await syncCards();
  }

  return { openCards, syncCards, beginDelete, cancelDelete, confirmDelete };
}
