import { appOrderText, handleProductReviewClick, renderProductReviews } from "./app-order-review.js";
import { escapeHtml } from "./shared.js";
import { loadProductReviews, productProofUrl, reviewProduct } from "../data/live-app-orders.js";

class AppProductReviews extends HTMLElement {
  version = 0;
  rows = [];

  connectedCallback() {
    this.onclick = event => this.handleClick(event);
    this.refresh();
  }

  t(key) { return appOrderText(this.lang, key); }

  async refresh() {
    const version = ++this.version;
    this.rows = [];
    this.innerHTML = `<section class="orders-detail-card">
      <div class="orders-card-head">
        <h2 class="orders-card-title">${escapeHtml(this.t("title"))} <span data-review-count></span></h2>
        <span role="status">${escapeHtml(this.t("loading"))}</span>
        <button type="button" class="orders-secondary" data-review-refresh disabled>${escapeHtml(this.t("refresh"))}</button>
      </div>
      <div data-review-list hidden></div>
    </section>`;
    const button = this.querySelector("[data-review-refresh]");
    try {
      const rows = await loadProductReviews(this.client);
      if (!this.isConnected || version !== this.version) return;
      this.rows = rows;
      this.querySelector("[data-review-list]").innerHTML = renderProductReviews(rows, { escapeHtml, lang: this.lang });
      this.updateSummary();
    } catch {
      if (!this.isConnected || version !== this.version) return;
      const status = this.querySelector('[role="status"]');
      status.setAttribute("role", "alert");
      status.textContent = this.t("loadFailed");
    } finally {
      button.disabled = false;
    }
  }

  updateSummary() {
    const count = this.rows.length;
    this.querySelector("[data-review-count]").textContent = `(${count})`;
    this.querySelector('[role="status"]').textContent = this.t(count ? "guidance" : "empty");
    this.querySelector("[data-review-list]").hidden = !count;
  }

  async handleClick(event) {
    const refresh = this.querySelector("[data-review-refresh]");
    if (refresh.disabled) return;
    if (event.target.closest("[data-review-refresh]")) return this.refresh();
    if (!event.target.closest("[data-registration-action]")) return;
    const version = this.version;
    refresh.disabled = true;
    try {
      await handleProductReviewClick(event, this.rows, this.lang,
        (...args) => reviewProduct(...args, this.client), path => productProofUrl(path, this.client), id => {
          if (version !== this.version || !this.isConnected) return;
          this.rows = this.rows.filter(row => row.id !== id);
          this.updateSummary();
        });
    } finally {
      refresh.disabled = false;
    }
  }
}

if (!customElements.get("app-product-reviews")) customElements.define("app-product-reviews", AppProductReviews);
