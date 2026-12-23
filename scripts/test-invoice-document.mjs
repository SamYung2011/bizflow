import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mapDetail } from "../root-site/data/live-orders-query.js";
import { buildInvoiceDocument, toPrintableOrder } from "../root-site/bizflow/print/print-invoice.js";
import { printableInvoice } from "../supabase/functions/_shared/invoice-document/invoice-document.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
assert.doesNotMatch(read("../supabase/functions/_shared/invoice-document/invoice-document.js"), /\b(?:window|document)\b/);
for (const {name, invoice, customer} of JSON.parse(read("./fixtures/invoice-document/cases.json"))) {
  const expected = read("./fixtures/invoice-document/" + name + ".html");
  assert.equal(buildInvoiceDocument(toPrintableOrder(mapDetail(invoice, customer).order)), expected);
  assert.equal(buildInvoiceDocument(printableInvoice(invoice, customer)), expected);
  console.log("ok - both invoice render paths match " + name);
}
