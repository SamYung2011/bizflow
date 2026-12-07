import { HonnmonoAdminError } from "./app-feedback-api.js";

async function collectBatchCards({ readPage, pageCount, readIccid, signal }) {
  signal.throwIfAborted();
  const firstPage = await readPage(1);
  const total = firstPage?.total;
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new HonnmonoAdminError("responseError");
  }

  // Refreshing a card changes its position in the list. Read every page first.
  const iccids = new Set();
  const pages = pageCount(total);
  for (let page = 1; page <= pages; page += 1) {
    signal.throwIfAborted();
    const result = page === 1 ? firstPage : await readPage(page);
    if (result?.total !== total || !Array.isArray(result.items)) {
      throw new HonnmonoAdminError("simBatchListChanged");
    }
    for (const row of result.items) {
      const iccid = readIccid(row);
      if (!iccid || iccids.has(iccid)) {
        throw new HonnmonoAdminError("simBatchListChanged");
      }
      iccids.add(iccid);
    }
  }
  if (iccids.size !== total) throw new HonnmonoAdminError("simBatchListChanged");
  return iccids;
}

export async function runSimBatchRefresh({
  readPage, pageCount, readIccid, refresh, signal, report,
}) {
  const iccids = await collectBatchCards({ readPage, pageCount, readIccid, signal });
  signal.throwIfAborted();
  const progress = { total: iccids.size, completed: 0, partial: [], failed: [] };
  report(progress);

  // Keep a single carrier refresh in flight. One card can require several
  // separate OneLink calls for status, plans, usage and balance.
  for (const iccid of iccids) {
    signal.throwIfAborted();
    try {
      const result = await refresh(iccid);
      signal.throwIfAborted();
      const messages = Object.values(result.errors ?? {}).filter(Boolean);
      if (messages.length) progress.partial.push({ iccid, message: messages.join(" · ") });
    } catch (error) {
      signal.throwIfAborted();
      if ([401, 403, 429, 503].includes(error?.status)) throw error;
      progress.failed.push({ iccid, error });
    }
    progress.completed += 1;
    report(progress);
  }
}

export function renderSimBatchFeedback(batch, { t, escapeHtml, errorCopy }) {
  const progress = batch.progress;
  if (!batch.running && !progress && !batch.error) return "";

  const status = progress
    ? t(batch.running ? "simBatchProgress" : "simBatchResult", {
        total: progress.total,
        completed: progress.completed,
        success: progress.completed - progress.partial.length - progress.failed.length,
        partial: progress.partial.length,
        failed: progress.failed.length,
      })
    : batch.running ? t("simBatchPreparing") : "";

  const issues = !batch.running && progress
    ? [
        ...progress.failed.map(({ iccid, error }) => ({ iccid, message: errorCopy(error) })),
        ...progress.partial,
      ]
    : [];
  const issueList = issues.length
    ? `<details><summary>${escapeHtml(t("simBatchIssues"))}</summary>
        <ul class="app-feedback-sim-failed">${issues.map(({ iccid, message }) =>
          `<li><code>${escapeHtml(iccid)}</code> ${escapeHtml(message)}</li>`,
        ).join("")}</ul>
      </details>`
    : "";

  return `<div class="app-feedback-sim-batch-result">
    <div role="status" data-sim-batch-status>${escapeHtml(status)}</div>
    ${batch.error ? `<div role="alert" class="app-feedback-alert">${escapeHtml(t("simBatchRefreshError", { message: errorCopy(batch.error) }))}</div>` : ""}
    ${issueList}
  </div>`;
}
