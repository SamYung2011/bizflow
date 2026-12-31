import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProductReviews } from "../../src/components/AppOrderReview.jsx";
import { I18nProvider } from "../../src/i18n.jsx";
import "../../root-site/components/app-product-reviews.js";

const params = new URLSearchParams(location.search);
const example = {
  id: "reg-1", source: "manual", status: "pending", product_name: "Adapter",
  app_product_kinds: { name_zh_hant: "DC Adaptor Pro" },
  app_review_terms: params.has("mode") ? { mode: params.get("mode") } :
    { mode: "invoice", purchaseDate: "2026-04-09", warrantyEndsOn: "2028-04-09" },
  channel: "online", order_ref: "TEST-1",
  proof_path: "test-owner/receipt.pdf", purchase_phone: "+85260000001", account_phone: "+85260000002", created_at: "2026-12-18T00:00:00Z",
};
let rows = params.has("empty") ? [] : [example];
window.addRegistration = () => { rows = [example]; };
window.failRead = params.has("error");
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
        if (fields !== "id" && !fields.split(",").includes("app_review_terms")) throw Error("Missing database expiry");
        return this;
      }, eq(key, value) { filters[key] = value; return this; },
      async order() {
        window.reads++;
        if (window.failRead) return { error: new Error("fixture read failure") };
        return { data: rows.filter(row => Object.entries(filters).every(([k,v]) => row[k] === v)) };
      },
      update(values) { window.saved = values; return this; },
      async single() { window.filters = filters; return { data: { id: filters.id } }; },
    };
  },
};
const root = document.getElementById("root");
if (params.get("app") === "root") {
  await Promise.all([import("../../root-site/tokens/tokens.css"), import("../../root-site/tokens/base.css"),
    import("../../root-site/bizflow/orders.css")]);
  root.className = "orders-page";
  root.style.padding = "20px";
  const el = document.createElement("app-product-reviews");
  el.client = client;
  el.lang = params.get("lang") || "zh";
  root.append(el);
} else {
  createRoot(root).render(<I18nProvider><QueryClientProvider client={new QueryClient()}>
    <ProductReviews client={client} /></QueryClientProvider></I18nProvider>);
}
