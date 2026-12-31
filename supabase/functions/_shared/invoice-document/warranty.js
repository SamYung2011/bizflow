import { asNumber, asText, dateParts } from "./values.js";

// Keep in sync with bizflow_invoice_warranty_months. The invoice issue
// date selects the term even when a line still carries an older snapshot.
export function invoiceWarrantyMonths(invoiceDate, originalMonths) {
  const months = Math.trunc(asNumber(originalMonths));
  if (months <= 0) return 0;
  const parts = dateParts(invoiceDate);
  if (parts && `${parts.year}-${parts.month}-${parts.day}` >= "2026-11-19") return 12;
  return months;
}

// Calendar months with the same end-of-month clamp as PostgreSQL.
export function addMonthsClamped(dateValue, months) {
  const parts = dateParts(dateValue);
  if (!parts || !Number.isFinite(months) || months <= 0) return null;
  const monthIndex = Number(parts.month) - 1 + Math.trunc(months);
  const year = Number(parts.year) + Math.floor(monthIndex / 12);
  const month = monthIndex % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Number(parts.day), lastDay);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// 非保修項黑名單：運費 / 配件 / 費用類 不進保修提醒
const NON_WARRANTY_REGEX = /運費|郵費|shipping|freight|防水盒|防水袋|押金|手續費/i;

export function isNonWarrantyItem(name) {
  return !name || NON_WARRANTY_REGEX.test(String(name));
}

function warrantyProductName(value) {
  return asText(value).replace(/\s+-\s+Default Title$/i, "").trim().toLocaleLowerCase();
}

function warrantyRenewalKey(invoiceId, productId) {
  return `${asText(invoiceId)}\u0000${asText(productId)}`;
}

// Both staff interfaces need the same product match and latest paid renewal.
export function createInvoiceWarrantyLookup(products, renewals = []) {
  const productById = new Map(products.map((product) => [String(product.id), product]));
  const productByName = new Map();
  for (const product of products) {
    const name = warrantyProductName(product.name);
    if (name && !productByName.has(name)) productByName.set(name, product);
  }
  const latestRenewalByLine = new Map();
  const orderedRenewals = [...renewals].sort((a, b) =>
    (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || String(b.id).localeCompare(String(a.id)));
  for (const renewal of orderedRenewals) {
    if (!renewal.invoice_id || !renewal.product_id) continue;
    const key = warrantyRenewalKey(renewal.invoice_id, renewal.product_id);
    if (!latestRenewalByLine.has(key)) latestRenewalByLine.set(key, renewal);
  }

  return (invoice, item) => {
    if (!invoice.date || isNonWarrantyItem(item?.name)) return null;
    const product = productById.get(String(item.product_id || "")) ?? productByName.get(warrantyProductName(item.name));
    const original = asNumber(item.warranty_months, asNumber(product?.warranty_months));
    const months = invoiceWarrantyMonths(invoice.date, original);
    if (months <= 0) return null;
    const renewal = product?.id ? latestRenewalByLine.get(warrantyRenewalKey(invoice.id, product.id)) : null;
    const expiry = renewal?.new_end ?? addMonthsClamped(invoice.date, months);
    return expiry ? { product, months, renewal, expiry } : null;
  };
}
