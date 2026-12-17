import assert from "node:assert/strict";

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
const manual = { ...account, kind: "dc_adaptor", purchasePhone: account.phone, channel: "dealer",
  proof: { mime: "application/pdf", data: btoa("%PDF-1.4 offline") } };

async function check(action: string, payload: object, result: unknown, expected: object, fail = false) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname !== "example.test") throw new Error("Unexpected fixture URL");
    const body = request.headers.get("content-type")?.includes("json") ? await request.json() : null;
    calls.push({ method: request.method, url: url.pathname, body });
    const rpc = url.pathname.startsWith("/rest/v1/rpc/");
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
    const names: Record<string,string> = {"product-kinds":"product_kinds","products":"product_list","products-confirm":"product_confirm","products-manual":"product_manual"};
    assert.equal(calls.filter(c=>c.url.endsWith("/bizflow_app_"+names[action])).length,1);
    return calls;
  } finally { globalThis.fetch = original; }
}

Deno.test("kinds accepts no user identity", async () => { await check("product-kinds",{},[],{kinds:[]}); });
Deno.test("list forwards the verified account", async () => {
  const calls = await check("products",account,[],{items:[]});
  assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone});
});
Deno.test("confirm forwards selected lines", async () => {
  const calls = await check("products-confirm",{...account,invoiceId:"A",positions:[2]},{registered:[2]},{registered:[2]});
  assert.deepEqual(calls[0].body,{p_account_key:account.accountKey,p_phone:account.phone,p_invoice_id:"A",p_positions:[2]});
});
Deno.test("manual stores the receipt under the verified account before recording it", async () => {
  const calls = await check("products-manual",manual,{id:"registered"},{id:"registered"});
  assert.equal(calls.length,2);assert.ok(calls[0].url.includes("/app-product-proofs/"+account.accountKey+"/"));
  assert.ok(calls[0].url.endsWith(".pdf"));
});
for (const failed of [false,true]) Deno.test("manual cleans up receipt on "+(failed?"RPC failure":"conflict"), async () => {
  const calls = await check("products-manual",manual,failed?{message:"error"}:{conflict:true},{conflict:true},failed);
  assert.equal(calls.length,3);assert.equal(calls[2].method,"DELETE");
  assert.deepEqual(calls[2].body,{prefixes:[calls[0].url.split("/app-product-proofs/")[1]]});
});
Deno.test("5 MiB proof survives the request round trip", async () => {
  await check("products-manual",{...manual,proof:{mime:"application/pdf",data:btoa("%PDF-"+"x".repeat(5*1024*1024-5))}},{id:"large"},{id:"large"});
});
