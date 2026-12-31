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
  for (const n of ["142","143","144"]) sql(migration(n));
  const nonstaff = "20000000-0000-0000-0000-000000000002";
  const product = randomUUID();
  const submit = (ref,kind='dc_adaptor_pro') => call(`bizflow_app_product_manual(gen_random_uuid(),
    '+85260000001','${kind}','+85260000001','2022-01-01','other','${ref}',NULL,gen_random_uuid())`);
  const terms = (id,user) => pg.asUser(`SELECT public.app_review_terms(r)
    FROM public.app_product_registrations r WHERE id='${id}'`,user);
  const approve = (id,date="NULL",user) => pg.asUser(`UPDATE public.app_product_registrations
    SET status='confirmed', purchase_date=${date}, warranty_ends_on='2099-01-01', reviewed_at=now(), reviewed_by=auth.uid()
    WHERE id='${id}' AND source='manual' AND status='pending' RETURNING purchase_date, warranty_ends_on`,user);
  sql(`INSERT INTO products(id,name,app_product_kind,warranty_months)
        VALUES ('${product}','Test Pro','dc_adaptor_pro',24);
    INSERT INTO invoices(id,invoice_number,date,status,items,created_at)
        SELECT n::text,n,d,s,'[{"name":"Test Pro","qty":1,"warranty_months":12}]','2023-01-01'
        FROM (VALUES(4101,'2024-02-29'::date,'Paid'),(4102,'2024-02-28','Unpaid'),
                    (4103,NULL,'Paid'),(4104,'2024-01-01','Paid'),(4105,'2024-01-02','Paid')) v(n,d,s);
    UPDATE invoices SET items=items||items WHERE invoice_number=4105;`);
  test("manual submission never trusts a client date or reveals the invoice", () => {
    const row=submit("DC #004101");
    assert.equal(row.status,"pending");
    assert.equal(row.expectedWarrantyEndsOn,null);
    assert.equal(sql(`SELECT purchase_date IS NULL AND invoice_id IS NULL FROM app_product_registrations WHERE id='${row.id}'`),"t");
    assert.deepEqual(JSON.parse(terms(row.id)), {mode:"invoice",purchaseDate:"2024-02-29",warrantyEndsOn:"2025-02-28"});
    assert.equal(terms(row.id,nonstaff),"");
    assert.equal(approve(row.id,"NULL",nonstaff),"");
    assert.equal(approve(row.id,"'2021-01-01'"),"2024-02-29|2025-02-28");
    assert.equal(approve(row.id),"");
    assert.equal(sql("SELECT count(*) FROM app_order_claims"),"0");
    assert.equal(sql("SELECT count(*) FROM invoices WHERE app_order_phone IS NOT NULL"),"0");
  });
  test("expired previews are rechecked and an existing renewal takes precedence", () => {
    const row=submit("4104");
    assert.equal(JSON.parse(terms(row.id)).warrantyEndsOn,"2025-01-01");
    sql(`INSERT INTO warranty_renewals(id,invoice_id,product_id,new_end)
         VALUES(gen_random_uuid(),'4104','${product}','2026-01-01')`);
    assert.equal(approve(row.id),"2024-01-01|2026-01-01");
  });
  test("no coverage from import time, unpaid sale, wrong product or ambiguous lines", () => {
    assert.equal(sql("SELECT warranty_ends_on IS NULL FROM bizflow_app_invoice_lines('4103')"),"t");
    for (const [ref,mode,kind] of [["4102","unpaid"],["4103","blocked"],["4101","blocked","d09"],["4105","blocked"]]) {
      const row=submit(ref,kind);
      assert.equal(JSON.parse(terms(row.id)).mode,mode);
      assert.throws(()=>approve(row.id,"'2024-01-01'"),/cannot be confirmed/);
      assert.equal(pg.asUser(`UPDATE app_product_registrations SET status='rejected',reviewed_at=now(),reviewed_by=auth.uid()
        WHERE id='${row.id}' RETURNING status`),"rejected");
    }
  });
  test("staff can verify external proof dates only, expiry follows catalog term", () => {
    const row=submit("external");
    assert.deepEqual(JSON.parse(terms(row.id)),{mode:"receipt"});
    assert.throws(()=>approve(row.id),/Verify the original/);
    assert.throws(()=>approve(row.id,"current_date+2"),/Verify the original/);
    assert.equal(approve(row.id,"'2024-02-29'"),"2024-02-29|2026-02-28");
  });
  test("no anonymous helper, no customer lookup by guessing a reference", () => {
    for (const role of ["anon","service_role"]) {
      assert.throws(()=>sql(`SET ROLE ${role}; SELECT public.app_review_terms(NULL::public.app_product_registrations)`),/permission denied/);
    }
    assert.equal(pg.asUser("SELECT public.app_review_terms(NULL::public.app_product_registrations)"),"");
    assert.equal(pg.asUser("SELECT has_schema_privilege('authenticated','bizflow_order_private','usage')"),"f");
  });
} finally { pg.close(); }
