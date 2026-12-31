import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { instrumentModule } from "./test-support/bounded-page-runtime.mjs";
import { attachWarrantySnapshot } from "../src/lib/invoiceItems.js";
import { itemWarrantyEnd } from "../src/lib/warranty.js";
import { buildCustomerGroups } from "../root-site/data/customer-groups.js";
import * as utils from "../root-site/data/live-snapshot-utils.js";
import * as warranty from "../supabase/functions/_shared/invoice-document/warranty.js";

const product = { id: "p", name: "Pro", warranty_months: 24, price: 100 };
const line = { name: product.name, qty: 1, price: 100 };
const dates = [
  ["2026-11-18", 24, "2028-11-18"],
  ["2026-11-19", 12, "2027-11-19"],
  ["2026-11-20", 12, "2027-11-20"],
  ["2028-02-29", 12, "2029-02-28"],
];
for (const [date, months, end] of dates) {
  const [snapshot] = attachWarrantySnapshot([line], [product], date);
  assert.equal(snapshot.warranty_months, months);
  assert.equal(itemWarrantyEnd({ ...line, warranty_months: "24" }, product, date), end);
  assert.equal(itemWarrantyEnd(snapshot, { ...product, warranty_months: 6 }, date), end);
}
assert.equal(itemWarrantyEnd({ ...line, warranty_months: 6 }, product, "2026-11-18"), "2027-05-18");
assert.equal(itemWarrantyEnd({ ...line, warranty_months: 0 }, product, "2026-11-19"), null);
assert.equal(itemWarrantyEnd({ name: "運費" }, product, "2026-11-19"), null);
assert.equal(itemWarrantyEnd(line, product, null), null);
assert.equal(warranty.invoiceWarrantyMonths("2026-11-18T15:59:59Z", 24), 24);
assert.equal(warranty.invoiceWarrantyMonths("2026-11-18T16:00:00Z", 24), 12);
console.log("ok - invoice snapshots, prior terms, exclusions, HK boundary and leap day");

function onDay(day) {
  return class extends Date {
    constructor(...args) { super(...(args.length ? args : [day + "T04:00:00Z"])); }
    static now() { return new this().getTime(); }
  };
}

// Exercise the offline warranty builder without any Supabase or browser storage.
const tables = {
  customers: [{ id: "c", name: "Local", phone: "60000001" }], customer_devices: [],
  products: [product], warranty_renewals: [],
  invoices: dates.map(([date], i) => ({
    id: String(i), date, customer_id: "c", created_at: "2026-12-01", items: [
      i === 2 ? line : { ...line, warranty_months: 24 }, { name: "Shipping", warranty_months: 24 }
    ]
  })),
};
const snapshot = instrumentModule(new URL("../root-site/data/live-snapshots.js", import.meta.url), {
  ...utils, ...warranty, Date: onDay("2026-12-31"), buildCustomerGroups,
  allRows: async table => tables[table],
  buildInventorySnapshot: null, buildNorthboundSnapshot: null, buildAliasesSnapshot: null,
  buildShopifyLinksSnapshot: null, buildExpenseSnapshot: null, buildWhatsappSnapshot: null
}, "buildWarrantySnapshot");
const read = async () => structuredClone((await snapshot()).items).map(r => [r.invoiceId, r.warrantyMonths, r.expiry]);
assert.deepEqual(await read(), [["1",12,"2027/11/19"], ["2",12,"2027/11/20"]]);
tables.warranty_renewals.push({ invoice_id: "1", product_id: "p", new_end: "2027-12-18", months: 12 });
assert.deepEqual(await read(), [["2",12,"2027/11/20"], ["1",12,"2027/12/18"]]);
console.log("ok - staff snapshot fallback, window membership and renewal precedence");

// Bundle the actual form handler and replace only its external client and clock.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("../supabase/functions/forms-buy/index.ts", import.meta.url))],
  bundle: true, write: false, format: "cjs", platform: "node", external: ["npm:*"]
});
for (const [day, months] of dates) {
  let saved, handler;
  const client = { from(table) {
    return {
      select() { return this; }, not() { return this; }, lt() { return this; }, order() { return this; },
      limit: async () => ({ data: [] }),
      then(resolve) { resolve({ data: table === "products" ? [product] : [] }); },
      insert(payload) { if (table === "invoices") saved = payload; return this; },
      single: async () => ({ data: { id: table } }),
    };
  } };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    Response, Date: onDay(day), require: () => ({ createClient: () => client }),
    Deno: { env: { get: () => "local" }, serve: fn => { handler = fn; } }
  });
  const response = await handler(new Request("http://localhost/", {
    method: "POST", body: JSON.stringify({ Name: "Local", Products: product.name })
  }));
  assert.equal(response.status, 200);
  assert.equal(saved.date, day);
  assert.equal(saved.items[0].warranty_months, months);
  assert.equal(saved.status, "Unpaid");
  assert.equal(saved.total, product.price);
}
console.log("ok - form checkout writes each invoice date and its matching warranty term");
