import { asArray, asNumber, asText, formatDate } from "./values.js";
import { INVOICE_PAGE, INVOICE_SHELL_HEAD, INVOICE_SHELL_TAIL } from "./invoice-template.js";
import { RECEIPT_FRAGMENT } from "./receipt-template.js";

const FEE_PATTERN = /運費|郵費|shipping|freight|押金|deposit|優惠|折扣|discount|手續費|service/i;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function displayInvoiceNumber(invoiceNumber, id) {
  return `#${invoiceNumber ?? asText(id).slice(0, 8)}`;
}

function normalizedItems(value) {
  return asArray(value).map((item, index) => ({
    id: item?.id ?? `line-${index + 1}`,
    name: asText(item?.name),
    quantity: asNumber(item?.qty, 1),
    price: asNumber(item?.price),
    productId: item?.product_id ?? null,
    warehouseId: item?.warehouse_id ?? null,
    warrantyMonths: item?.warranty_months ?? null,
    imeiCode: asText(item?.imei_code)
  }));
}

export function productItems(value) {
  return normalizedItems(value).filter((item) => item.name && !FEE_PATTERN.test(item.name));
}

export function invoiceFees(value) {
  const items = normalizedItems(value);
  const sum = (pattern) => items.filter((item) => pattern.test(item.name)).reduce((total, item) => total + item.price, 0);
  return {
    shipping: sum(/運費|郵費|shipping|freight/i),
    deposit: sum(/押金|deposit/i),
    discount: sum(/優惠|折扣|discount/i),
    service: sum(/手續費|service/i)
  };
}

export function invoiceNumber(order) {
  const raw = String(order?.orderNo ?? order?.id ?? "")
    .trim()
    .replace(/^#/, "")
    .replace(/^DC/i, "");
  return /^\d+$/.test(raw) ? raw.padStart(5, "0") : raw;
}

function moneyValue(value) {
  if (value === null || value === undefined || value === "") return "";
  const amount = Number(value);
  return Number.isFinite(amount)
    ? amount.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : String(value);
}

function itemRows(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && (item.name || item.quantity !== undefined || item.price !== undefined))
    .map((item) => `<div class="table-row">
      <div>${escapeHtml(item.name ?? "")}</div>
      <div>${escapeHtml(item.quantity ?? item.qty ?? "")}</div>
      <div class="col-price">${escapeHtml(moneyValue(item.price))}</div>
    </div>`)
    .join("");
}

const PRINT_FEES = Object.freeze([
  { key: "shipping", label: "Shipping" },
  { key: "deposit", label: "押金" },
  { key: "service", label: "手續費" },
  { key: "discount", label: "優惠折扣" }
]);

function feeRows(fees) {
  return PRINT_FEES.map(fee => {
    let value = Number(fees?.[fee.key]) || 0;
    if (fee.key === "discount") value = -Math.abs(value);
    return value ? `<div class="table-row" data-print-fee="${fee.key}"><div>${fee.label}</div><div>1</div><div class="col-price">${escapeHtml(moneyValue(value))}</div></div>` : "";
  }).join("");
}

export function toPrintableOrder(source, overrides = {}) {
  const row = source?.order ?? source ?? {};
  const detail = source?.detail ?? row.detail ?? {};
  const suppliedItems = detail.items ?? row.items;
  const sourceItems = Array.isArray(suppliedItems) ? suppliedItems : [];
  const customer = typeof row.customer === "object" ? row.customer?.name : row.customer;
  return {
    orderNo: detail.orderNo ?? row.orderNo ?? row.no ?? "",
    date: row.date ?? detail.date ?? "",
    customer: customer ?? row.customerName ?? row.name ?? "",
    phone: row.phone ?? detail.phone ?? "",
    email: detail.email ?? row.email ?? "",
    shippingAddress: detail.shippingAddress ?? row.shippingAddress ?? row.address ?? "",
    carModel: detail.carModel ?? row.carModel ?? "",
    items: sourceItems,
    fees: detail.fees ?? row.fees ?? {},
    paymentTotal: detail.paymentTotal ?? row.paymentTotal ?? "",
    ...overrides
  };
}

function replaceTemplate(template, values) {
  return Object.entries(values).reduce(
    (output, [key, value]) => output.replace(key, value),
    template
  );
}

export function buildInvoiceDocument(order, mode = { invoice: true, receipt: true }) {
  if (!mode.invoice && !mode.receipt) return "";

  const subject = escapeHtml(invoiceNumber(order));
  const date = escapeHtml(order?.date ?? "");
  const customer = escapeHtml(order?.customer ?? order?.customerName ?? "");
  const phone = escapeHtml(order?.phone ?? "");
  const email = escapeHtml(order?.email ?? "");
  const address = escapeHtml(order?.shippingAddress ?? order?.address ?? "");
  // 快照只有合并车型字段，按单据约定整串放 make 行，model 行诚实留空。
  const carMake = escapeHtml(order?.carModel ?? "");
  const rows = itemRows(order?.items);
  const fees = feeRows(order?.fees);
  const total = escapeHtml(moneyValue(order?.paymentTotal));

  const invoicePage = mode.invoice
    ? replaceTemplate(INVOICE_PAGE, {
        "{{subject_line}}": subject,
        "{{date}}": date,
        "{{customer_name}}": customer,
        "{{customer_phone}}": phone,
        "{{customer_email}}": email,
        "{{customer_address}}": address,
        "{{car_make}}": carMake,
        "{{car_model}}": "",
        "{{Total_Sum}}": total,
        "{{invoice_rows}}": rows,
        "{{invoice_fee_rows}}": fees
      })
    : "";

  const receiptPage = mode.receipt
    ? replaceTemplate(
        RECEIPT_FRAGMENT.replace(
          'class="page receipt-page"',
          `class="${mode.invoice ? "page receipt-page" : "page"}"`
        ),
        {
          "{{r_subject_line}}": subject,
          "{{r_date}}": date,
          "{{r_customer_name}}": customer,
          "{{r_customer_phone}}": phone,
          "{{r_customer_email}}": email,
          "{{r_customer_address}}": address,
          "{{r_car_make}}": carMake,
          "{{r_car_model}}": "",
          "{{r_Total_Sum}}": total,
          "{{r_rows}}": rows,
          "{{r_fee_rows}}": fees
        }
      )
    : "";

  return INVOICE_SHELL_HEAD + invoicePage + receiptPage + INVOICE_SHELL_TAIL;
}

export function printableInvoice(invoice, customer) {
  return toPrintableOrder({
    orderNo: displayInvoiceNumber(invoice.invoice_number, invoice.id),
    date: formatDate(invoice.date),
    customer: asText(customer?.name, "—"),
    phone: asText(customer?.phone),
    email: asText(customer?.email),
    shippingAddress: asText(customer?.address),
    carModel: [asText(customer?.car_make), asText(customer?.car_model)].join(" ").trim(),
    items: productItems(invoice.items),
    fees: invoiceFees(invoice.items),
    paymentTotal: asNumber(invoice.total),
  });
}
