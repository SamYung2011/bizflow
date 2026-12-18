import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProductReviews } from "../../src/components/AppOrderReview.jsx";
import { I18nProvider } from "../../src/i18n.jsx";
import { renderProductReviews, handleProductReviewClick } from "../../root-site/components/app-order-review.js";
import { loadProductReviews, reviewProduct, productProofUrl } from "../../root-site/data/live-app-orders.js";

const params = new URLSearchParams(location.search);
let rows = params.has("empty") ? [] : [{
  id: "reg-1", source: "manual", status: "pending", product_name: "Adapter",
  app_product_kinds: { name_zh_hant: "DC Adaptor Pro" },
  purchase_date: "2028-01-31", expected_warranty_ends_on: "2028-02-29", channel: "online", order_ref: "TEST-1",
  proof_path: "test-owner/receipt.pdf", purchase_phone: "+85260000001", account_phone: "+85260000002", created_at: "2026-12-18T00:00:00Z",
}];
window.reads = 0;
const client = {
  storage: {
    from(bucket) {
      return { async createSignedUrl(path, seconds) {
        window.signed = { bucket, path, seconds };
        return { data: { signedUrl: "about:blank#q1-receipt" } };
      } };
    },
  },
  auth: { getSession: async () => ({ data: { session: { user: { id: "staff-1" } } } }) },
  from(table) {
    if (table !== "app_product_registrations") throw Error(table);
    const filters = {};
    return {
      select(fields) {
        if (fields !== "id" && !fields.split(",").includes("expected_warranty_ends_on")) throw Error("Missing database expiry");
        return this;
      }, eq(key, value) { filters[key] = value; return this; },
      async order() { window.reads++; return { data: rows.filter(row => Object.entries(filters).every(([k,v]) => row[k] === v)) }; },
      update(values) { window.saved = values; return this; },
      async single() { window.filters = filters; return { data: { id: filters.id } }; },
    };
  },
};
const root = document.getElementById("root");
if (params.get("app") === "root") {
  rows = await loadProductReviews(client);
  const escapeHtml = text => { const span = document.createElement("span"); span.textContent = text; return span.innerHTML; };
  root.innerHTML = renderProductReviews(rows, { lang: "zh", escapeHtml });
  root.onclick = event => handleProductReviewClick(event, rows, "zh",
    (...args) => reviewProduct(...args, client), path => productProofUrl(path, client), id => { rows = rows.filter(row => row.id !== id); });
} else {
  createRoot(root).render(<I18nProvider><QueryClientProvider client={new QueryClient()}>
    <ProductReviews client={client} /></QueryClientProvider></I18nProvider>);
}
