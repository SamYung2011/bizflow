import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBoundedReadPg } from "./test-support/bounded-read-pg.mjs";

const pg = createBoundedReadPg(fileURLToPath(new URL("../", import.meta.url)));
const folder = new URL("../migrations/", import.meta.url);
const migration = n => readFileSync(new URL(readdirSync(folder).find(x => x.startsWith(n + "_")), folder), "utf8");
const { sql } = pg;
const service = statement => sql("SET ROLE service_role; " + statement);
const call = expr => JSON.parse(service("SELECT " + expr));
let passed = 0;
function test(name, fn) { fn(); console.log("ok " + (++passed) + " - " + name); }

try {
  sql(`CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean);
    CREATE TABLE storage.objects(bucket_id text,name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO authenticated;
    GRANT SELECT ON storage.objects TO authenticated;
    ALTER ROLE service_role BYPASSRLS;
    ALTER TABLE customers ALTER COLUMN id SET DEFAULT gen_random_uuid(),
      ADD COLUMN company text, ADD COLUMN shopify_customer_id text;
    ALTER TABLE invoices ADD COLUMN shopify_order_id text, ADD COLUMN legacy_skip_deduct boolean;
    -- The generic test fixture uses text. Model the deployed integer column.
    ALTER TABLE invoices RENAME COLUMN invoice_number TO fixture_number;
    ALTER TABLE invoices ADD COLUMN invoice_number integer;
    ALTER TABLE line_item_aliases ADD COLUMN verified boolean;
    CREATE TABLE inventory_movements(invoice_id text,type text,delta integer,product_id uuid,warehouse_id uuid,reason text);
    CREATE TABLE shopify_variant_links(shopify_variant_id text,bizflow_product_id uuid,qty integer);
    GRANT SELECT ON products,invoices,customers,warranty_renewals,line_item_aliases,shopify_variant_links TO service_role;
    GRANT UPDATE ON invoices TO service_role;`);
  for (const n of ["079","132","133","134","135","136"]) sql(migration(n));
  for (const n of ["142","143","144","145","145"]) sql(migration(n));
  const p = "+85260001234", q = "+85260001235", a=randomUUID(), b=randomUUID(), x=randomUUID(), y=randomUUID();
  const list = (phone=p,account=a) => call(`bizflow_app_order_lookup('${phone}','${account}',100)`);
  const verify = (n,phone=p,account=a) => call(`bizflow_app_verify_invoice('${account}','${phone}','${n}')`);
  const purchases = (account=a) => call(`bizflow_app_my_products('${account}','${p}',100)`);
  const confirm = id => call(`bizflow_app_product_confirm('${a}','${p}','${id}',ARRAY[1])`).registered;
  const pdf = (id,account=a) => service(`SELECT bizflow_app_invoice_document('${account}','${p}','${id}') IS NOT NULL`);
  const insert = (id,customer=x,status="Paid",number=id) => sql(`INSERT INTO invoices(id,invoice_number,customer_id,date,created_at,status,items)
    VALUES ('${id}',${number},'${customer}','2024-02-29',${id===1502?"'2021-01-01'":"now()"},'${status}','[{"name":"Pro","qty":1,"warranty_months":24}]')`);
  const ids = () => list().items.map(i=>i.invoiceId).sort();
  sql(`INSERT INTO customers(id,name,phone) VALUES ('${x}','A','6000 1234'),('${y}','B','+85260001235');
       INSERT INTO products(id,name,app_product_kind,warranty_months) VALUES(gen_random_uuid(),'Pro','dc_adaptor_pro',24)`);
  insert(1502); insert(1506); insert(9692,y,"Unpaid");
  test("old and new invoices match one customer without invoice phone or staff edits",()=>{
    assert.deepEqual(ids(),['1502','1506']); assert.equal(list().needsInvoiceNumber,false);
    assert.equal(list().items[0].items[0].warrantyEndsOn,'2026-02-28');
    assert.equal(sql("SELECT count(*) FROM invoices WHERE app_order_phone IS NOT NULL"),"0");
    assert.equal(purchases().newPurchases.length,2); assert.equal(pdf('1502'),'t');
  });
  test("same phone across profiles hides data from every read, even after a previous claim",()=>{
    sql(`UPDATE customers SET phone='(852) 6000-1234' WHERE id='${y}'`);
    assert.deepEqual(list(),{items:[],needsInvoiceNumber:true});
    assert.deepEqual(purchases(),{items:[],newPurchases:[]});
    assert.equal(pdf('1502'),'f'); assert.deepEqual(confirm('1502'),[]);
    assert.deepEqual(call(`bizflow_app_order_list('${p}','${a}',100)`),[]);
  });
  test("wrong reference, other phone and unverified callers get no details",()=>{
    assert.deepEqual(verify('DC04567'),{verified:false});
    assert.equal(verify('DC01502',q).verified,false);
    assert.deepEqual(call(`bizflow_app_order_lookup('${p}','${a}',0)`),{items:[],needsInvoiceNumber:false});
    assert.deepEqual(ids(),[]);
  });
  test("DC prefix and leading zeroes verify only one invoice for the owner",()=>{
    assert.equal(verify("dc-#01502").verified,true);
    sql("UPDATE invoices SET app_order_phone=app_order_phone WHERE id='1502'");
    assert.deepEqual(ids(),["1502"]); assert.equal(list().needsInvoiceNumber,true);
    assert.equal(pdf('1502'),'t');assert.equal(pdf('1506'),'f');
    assert.deepEqual(list(p,b).items,[]);assert.equal(pdf('1502',b),'f');
    assert.equal(purchases().newPurchases.length,1);
    assert.deepEqual(confirm(1502),[1]); assert.equal(purchases().items.length,1);
    assert.equal(verify('DC01502').verified,true);
  });
  test("unpaid invoice can be verified and displayed but not claimed or downloaded",()=>{
    assert.equal(verify('9692').verified,true);assert.deepEqual(ids(),['1502','9692']);
    assert.equal(list().items.find(i=>i.invoiceId==='9692').paid,false);
    assert.equal(pdf(9692),'f');assert.deepEqual(confirm(9692),[]);
    assert.equal(sql("SELECT count(*) FROM app_order_claims WHERE invoice_id='9692'"),"0");
    sql("UPDATE invoices SET status='Paid' WHERE id='9692'");assert.deepEqual(ids(),['1502','9692']);
    assert.equal(pdf(9692),'t');
  });
  test("duplicate numbers do not unlock multiple invoices",()=>{
    assert.throws(()=>insert(8888,y,'Paid',1506),/invoices_invoice_number_uniq/);
    insert(8888,y);
    assert.deepEqual(ids(),['1502','9692']);
    assert.equal(verify('DC01506').verified,true);assert.deepEqual(ids(),['1502','1506','9692']);
  });
  test("changing invoice identity invalidates the proof, including in My Products",()=>{
    sql("UPDATE invoices SET invoice_number=4502 WHERE id='1502'");
    assert.deepEqual(ids(),['1506','9692']);assert.equal(purchases().items.length,0);assert.equal(pdf(1502),'f');
    assert.equal(verify('DC04502').verified,true);assert.equal(purchases().items.length,1);
    sql(`UPDATE invoices SET customer_id='${y}' WHERE id='1502'`);
    assert.equal(pdf(1502),'f');
  });
  test("staff override and clear are respected",()=>{
    sql(`UPDATE invoices SET app_order_phone='${q}' WHERE id='1506'`);
    assert.equal(pdf(1506),'f');assert.equal(verify('1506').verified,false);
    assert.equal(list(q).items[0].invoiceId,'1506');
    sql("UPDATE invoices SET app_order_phone=NULL WHERE id='1506'");
    assert.equal(verify('1506').verified,false);assert.equal(list(q).items.length,0);
  });
  test("per-phone limit persists across accounts and expires",()=>{
    for(let i=0;i<5;i++)verify('88889');
    assert.deepEqual(verify('DC08888',p,b),{verified:false,rateLimited:true});
    sql("UPDATE bizflow_order_private.invoice_limits SET failures=ARRAY[now()-interval '16 minutes']");
    assert.equal(verify('DC08888').verified,true);
  });
  test("disputes block access even with invoice number",()=>{
    assert.ok(ids().includes('8888'));
    assert.equal(service(`SELECT bizflow_app_order_dispute('8888','${a}','${p}')`),'t');
    assert.equal(verify('DC08888').verified,false);assert.equal(pdf('8888'),'f');
    assert.ok(!ids().includes("8888"));
  });
  test("mainland fallback, international formats and changed numbers",()=>{
    const z=randomUUID();
    sql(`INSERT INTO customers(id,phone_mainland) VALUES('${z}','138 0000 0000')`);
    insert(9822,z,"Unpaid");assert.equal(list("+8613800000000").items.length,1);
    sql(`UPDATE customers SET phone='+44 7700 900100',phone_mainland=NULL WHERE id='${z}'`);
    assert.equal(list("+8613800000000").items.length,0);assert.equal(list("+447700900100").items.length,1);
  });
  test("anonymous and direct authenticated RPC calls cannot read candidates, verify or inspect proofs",()=>{
    for(const role of ['anon','authenticated']){
      for(const rpc of ['bizflow_app_phone_matches(uuid,text)','bizflow_app_order_lookup(text,uuid,bigint)','bizflow_app_verify_invoice(uuid,text,text)'])
        assert.equal(sql(`SELECT has_function_privilege('${role}','public.${rpc}','EXECUTE')`),'f');
      assert.equal(sql(`SELECT has_schema_privilege('${role}','bizflow_order_private','USAGE')`),'f');
    }
  });
} finally {pg.close();}
