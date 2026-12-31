import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

const token = "p".repeat(48);
Deno.env.set("HONNMONO_PHONE_RELAY_TOKEN", token);
Deno.env.set("SUPABASE_URL", "https://example.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "offline-test-service-key");
// Exercise the same handler registered by the deployed entry point without opening a socket.
let handler!: (request: Request) => Promise<Response>;
const serve = Object.getOwnPropertyDescriptor(Deno, "serve")!;
Object.defineProperty(Deno, "serve", { configurable: true, value: (callback: typeof handler) => { handler = callback; } });
try { await import("./index.ts"); } finally { Object.defineProperty(Deno, "serve", serve); }
const account = { accountKey: "00000000-0000-4000-8000-000000000001", phone: "+85260000001" };
const manual = { ...account, submissionId: "00000000-0000-4000-8000-000000000009", kind: "dc_adaptor", purchasePhone: account.phone, channel: "dealer",
  proof: { mime: "application/pdf", data: btoa("%PDF-1.4 offline") } };

async function check(action: string, payload: object, result: unknown, expected: object, fail = false, cleanupFails = false) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname !== "example.test") throw new Error("Unexpected fixture URL");
    const upload = request.method === "POST" && url.pathname.startsWith("/storage/v1/object/app-product-proofs/");
    const body = upload ? new Uint8Array(await request.arrayBuffer()) : await request.json();
    calls.push({ method: request.method, url: url.pathname, body });
    const rpc = url.pathname.startsWith("/rest/v1/rpc/");
    if (request.method === "DELETE" && cleanupFails) return Response.json({message:"delete failed"}, {status:403});
    if (url.pathname.endsWith("/bizflow_app_product_manual") && result && typeof result === "object" && "id" in result) {
      return Response.json({proofPath: body.p_proof_path, ...result});
    }
    return Response.json(rpc ? result : {}, { status: rpc && fail ? 500 : 200 });
  };
  const send = (secret: string) => handler(new Request("https://offline.test", { method: "POST",
    headers: { "x-honnmono-phone-token": secret }, body: JSON.stringify({ action, ...payload }) }));
  try {
    assert.equal((await send("invalid")).status,401);
    assert.equal(calls.length,0);
    const reply = await send(token);
    assert.equal(reply.status,fail ? 502 : 200);
    if (!fail) assert.deepEqual(await reply.json(),expected);
    const names: Record<string,string> = {"orders":"order_lookup","verify-invoice":"verify_invoice","product-kinds":"product_kinds","products":"my_products","products-confirm":"product_confirm","products-manual":"product_manual"};
    assert.equal(calls.filter(c=>c.url.endsWith("/bizflow_app_"+(names[action] ?? action.replace("-","_")))).length,1);
    return calls;
  } finally { globalThis.fetch = original; }
}

Deno.test("orders returns a shared-number prompt without exposing hidden invoices", async () => {
  const expected = { items: [], needsInvoiceNumber: true };
  const calls = await check("orders", {...account,verifiedAt:1234}, expected, expected);
  assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone,p_verified_at:1234});
});
Deno.test("verify-invoice forwards the trusted identity and only returns the outcome", async () => {
  for (const result of [{verified:true,rateLimited:false},{verified:false,rateLimited:true}]) {
    const calls = await check("verify-invoice",{...account,verifiedAt:1234,reference:"DC01506"},
      {...result,invoiceId:"private"},result);
    assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone,p_reference:"DC01506"});
  }
});
Deno.test("kinds accepts no user identity", async () => { await check("product-kinds",{},[],{kinds:[]}); });
Deno.test("list forwards the verified account", async () => {
  const result = {items:[],newPurchases:[{invoiceId:"A",position:2}]};
  const calls = await check("products",{...account,verifiedAt:1234},result,result);
  assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone,p_verified_at:1234});
});
Deno.test("confirm forwards selected lines", async () => {
  const calls = await check("products-confirm",{...account,invoiceId:"A",positions:[2]},{registered:[2]},{registered:[2]});
  assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone,p_invoice_id:"A",p_positions:[2]});
});
Deno.test("manual stores the receipt under the verified account before recording it", async () => {
  const calls = await check("products-manual",manual,{id:"registered"},{id:"registered"});
  assert.equal(calls.length,2);assert.ok(calls[0].url.includes("/app-product-proofs/"+account.accountKey+"/"));
  assert.ok(calls[0].url.endsWith(".pdf"));
  assert.equal((calls[1].body as {p_submission_id: string}).p_submission_id,manual.submissionId);
});
for (const failed of [false,true]) Deno.test("manual cleans up receipt on "+(failed?"RPC failure":"conflict"), async () => {
  const calls = await check("products-manual",manual,failed?{message:"error"}:{conflict:true},{conflict:true},failed);
  assert.equal(calls.length,3);assert.equal(calls[2].method,"DELETE");
  assert.deepEqual(calls[2].body,{prefixes:[calls[0].url.split("/app-product-proofs/")[1]]});
});
Deno.test("5 MiB PDF matches the storage upload byte for byte", async () => {
  const original = new Uint8Array(5 * 1024 * 1024);
  for (let i = 0; i < original.length; i++) original[i] = (i * 31 + 7) & 255;
  original.set(new TextEncoder().encode("%PDF-"));
  const proof = { mime: "application/pdf", data: Buffer.from(original).toString("base64") };
  const calls = await check("products-manual", {...manual, proof}, {id:"large"}, {id:"large"});
  const upload = calls[0].body;
  assert.ok(upload instanceof Uint8Array);
  assert.equal(upload.length, original.length);
  assert.deepEqual(upload, original);
});
Deno.test("retry discards only the newly uploaded duplicate receipt", async () => {
  const calls = await check("products-manual", manual, {id:"existing",proofPath:"original.pdf"}, {id:"existing"});
  const newPath = calls[0].url.split("/app-product-proofs/")[1];
  assert.deepEqual(calls[2].body,{prefixes:[newPath]});
  assert.notEqual(newPath,"original.pdf");
});
Deno.test("cleanup failure preserves the original conflict or invalid kind", async () => {
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args) => { warnings.push(args); };
  try {
    for (const result of [{conflict:true}, {error:"invalid_kind"}]) {
      const calls = await check("products-manual", manual, result, result, false, true);
      assert.equal(calls[2].method,"DELETE");
      assert.deepEqual(warnings.splice(0), [["product_proof_cleanup_failed"]]);
    }
  } finally { console.warn = warn; }
});

Deno.test("invoice PDF authorizes before lookup and preserves the rendered attachment bytes", async () => {
  const original = globalThis.fetch;
  const bytes = Buffer.concat([Buffer.from("%PDF-"), Buffer.from(Array.from({length:256}, (_, i) => i))]);
  const customer = { name: "Invoice Fixture" };
  const invoice = { id: "fixture", invoice_number: 1525, items: [{ name:"Shipping", price:20 }] };
  let found = false, status = 200, renders = 0, lookups = 0;
  Deno.env.set("INVOICE_PDF_RENDER_URL","http://render.test:3000");
  globalThis.fetch = async (input, init) => {
    const req = new Request(input,init);
    if (req.url === "https://example.test/rest/v1/rpc/bizflow_app_invoice_document") {
      lookups++;
      assert.deepEqual(await req.json(), {p_account_key:account.accountKey,p_phone:account.phone,p_invoice_id:"fixture"});
      return Response.json(found ? {invoice,customer} : null);
    }
    assert.equal(req.url,"http://render.test:3000/forms/chromium/convert/html");
    renders++;
    const form = await req.formData(), file = form.get("files") as File;
    assert.equal(file.name,"index.html"); const html = await file.text();
    for (const value of ["01525","Invoice Fixture",'data-print-fee="shipping"',"receipt-page"]) assert.ok(html.includes(value));
    assert.deepEqual(["preferCssPageSize","printBackground","waitDelay"].map(k=>form.get(k)),["true","true","500ms"]);
    return new Response(bytes, {status});
  };
  const send = (t: string) => handler(new Request("https://offline.test", {method:"POST", headers:{"x-honnmono-phone-token":t},
    body:JSON.stringify({...account,action:"invoice-pdf",invoiceId:"fixture"})}));
  try {
    assert.equal((await send("invalid")).status,401); assert.equal(lookups,0);
    assert.deepEqual(await (await send(token)).json(),{found:false}); assert.equal(renders,0);
    found = true;
    const result = await (await send(token)).json();
    assert.equal(result.fileName,"DC01525.pdf"); assert.equal(result.invoiceNumber,"DC01525");
    assert.deepEqual(Buffer.from(result.pdf,"base64"),bytes);
    status=500; assert.equal((await send(token)).status,502); assert.equal(renders,2);
  } finally { globalThis.fetch = original; }
});

for (const action of ["care-list","care-submit","care-stop"]) {
  Deno.test(action + " forwards verified owner and applicable fields only", async () => {
    const payload = { ...account, registrationId: manual.submissionId, optIn: true, northboundUntil: "2027-03-31" };
    const result = action === "care-list" ? {items:[]} : {registrationId:payload.registrationId};
    const calls = await check(action,payload,result,result);
    const expected: Record<string,unknown> = {p_account_key:account.accountKey,p_phone:account.phone};
    if (action !== "care-list") expected.p_registration_id = payload.registrationId;
    if (action === "care-submit") Object.assign(expected,{p_opt_in:true,p_northbound_until:"2027-03-31"});
    assert.deepEqual(calls[0].body,expected);
  });
  Deno.test(action + " rejects malformed input before RPC", async () => {
    const payload = action === "care-list" ? {...account,phone:"bad"} : {...account,registrationId: action === "care-stop" ? "bad" : manual.submissionId,optIn:true,northboundUntil:"2027-02-29"};
    const res = await handler(new Request("https://offline.test",{method:"POST",headers:{"x-honnmono-phone-token":token},body:JSON.stringify({action,...payload})}));
    assert.equal(res.status,400);assert.deepEqual(await res.json(),{error:"invalid request"});
  });
}
