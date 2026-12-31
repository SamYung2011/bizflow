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
  for (const n of ["142","143","144","145"]) sql(migration(n));
  // Keep the staff list window and the "future proof" gate deterministic.
  sql(`CREATE OR REPLACE FUNCTION public.bizflow_app_care_today() RETURNS date
       LANGUAGE sql STABLE SET search_path='' AS $$SELECT DATE '2026-12-31'$$;
      ALTER TABLE warranty_renewals ADD COLUMN customer_id uuid, ADD COLUMN created_by uuid;
      GRANT UPDATE ON invoices TO authenticated;
      CREATE FUNCTION public.bizflow_task_owner_scope(uuid)
        RETURNS TABLE(task_id uuid, is_visible boolean, active_assignee_ids uuid[])
        LANGUAGE sql AS $$ SELECT NULL::uuid, false, NULL::uuid[] WHERE false $$;`);
  sql(migration("096"));
  for (const n of ["108","119","131"]) {
    sql(migration(n).replaceAll("(now() AT TIME ZONE 'Asia/Hong_Kong')::date","DATE '2026-12-31'"));
  }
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
    UPDATE invoices SET customer_id=gen_random_uuid() WHERE invoice_number=4104;
    UPDATE invoices SET items=items||items WHERE invoice_number=4105;`);
  const customer = randomUUID();
  sql(`INSERT INTO customers(id,name,phone) VALUES ('${customer}','Test customer','60000002');
    INSERT INTO invoices(id,invoice_number,customer_id,date,status,items,created_at)
      SELECT n::text,n,'${customer}',d,'Paid',jsonb_build_array(jsonb_build_object('name','Test Pro','qty',1) || fields),created
      FROM (VALUES
        (4201,'2026-11-18'::date,'{"warranty_months":24}'::jsonb,'2026-12-11'::date),
        (4202,'2026-11-19','{"warranty_months":24}','2026-10-01'),
        (4203,'2026-11-20','{}','2026-12-11'),
        (4204,'2026-11-21','{"warranty_months":6}','2026-12-11'),
        (4205,'2026-11-22','{"warranty_months":0}','2026-12-11'),
        (4206,'2028-02-29','{"warranty_months":24}','2026-12-11'),
        (4207,'2026-11-24','{"name":"Shipping","product_id":"${product}","warranty_months":24}','2026-12-11')
      ) f(n,d,fields,created);`);
  const oldReceipt=submit('existing-receipt'), oldInvoice=submit('DC 04202');
  assert.equal(approve(oldReceipt.id,"'2026-11-19'"),"2026-11-19|2028-11-19");
  assert.equal(approve(oldInvoice.id),"2026-11-19|2028-11-19");
  const before=sql("SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoices i");
  sql(migration("146"));
  sql(migration("146"));
  assert.equal(sql("SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoices i"),before);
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
    pg.asUser(`INSERT INTO warranty_renewals(id,invoice_id,product_id,months,paid_at)
         VALUES(gen_random_uuid(),'4104','${product}',12,'2025-01-01')`);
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
  test("pre-cutover external receipts retain catalog terms and require staff verification", () => {
    const row=submit("external");
    assert.deepEqual(JSON.parse(terms(row.id)),{mode:"receipt"});
    assert.throws(()=>approve(row.id),/Verify the original/);
    assert.throws(()=>approve(row.id,"'2027-01-02'"),/Verify the original/);
    assert.equal(approve(row.id,"'2024-02-29'"),"2024-02-29|2026-02-28");
  });
  test("no anonymous helper, no customer lookup by guessing a reference", () => {
    for (const role of ["anon","service_role"]) {
      assert.throws(()=>sql(`SET ROLE ${role}; SELECT public.app_review_terms(NULL::public.app_product_registrations)`),/permission denied/);
    }
    assert.equal(pg.asUser("SELECT public.app_review_terms(NULL::public.app_product_registrations)"),"");
    assert.equal(pg.asUser("SELECT has_schema_privilege('authenticated','bizflow_order_private','usage')"),"f");
  });
  const lineEnd = id => service(`SELECT warranty_ends_on FROM bizflow_app_invoice_lines('${id}')`);
  const effective = id => service(`SELECT bizflow_app_base_warranty_end(r) FROM app_product_registrations r WHERE id='${id}'`);
  test("invoice date drives the inclusive cutover for snapshots and catalog fallbacks", () => {
    assert.equal(lineEnd(4201),"2028-11-18");
    assert.equal(lineEnd(4202),"2027-11-19");
    assert.equal(lineEnd(4203),"2027-11-20");
    assert.equal(lineEnd(4204),"2027-11-21");
    assert.equal(lineEnd(4205),"");
    assert.equal(lineEnd(4206),"2029-02-28");
    assert.equal(lineEnd(4207),"");
    assert.equal(sql(`SELECT bizflow_add_months_clamped('2026-11-19',24)`),"2028-11-19");
  });
  test("confirmed evidence is retained, effective cover changes for invoices and external receipts", () => {
    for (const id of [oldReceipt.id,oldInvoice.id]) {
      assert.equal(sql(`SELECT warranty_ends_on FROM app_product_registrations WHERE id='${id}'`),"2028-11-19");
      assert.equal(effective(id),"2027-11-19");
      const owner = sql(`SELECT account_key FROM app_product_registrations WHERE id='${id}'`);
      assert.equal(call(`bizflow_app_product_list('${owner}','+85260000001')`)[0].warrantyEndsOn,"2027-11-19");
      assert.equal(call(`bizflow_app_care_list('${owner}','+85260000001')`).items[0].baseEndsOn,"2027-11-19");
    }
  });
  test("manual approvals use the verified receipt date or matched invoice, never a submitted expiry", () => {
    for (const [day,end] of [["2026-11-18","2028-11-18"],["2026-11-19","2027-11-19"],["2026-11-20","2027-11-20"]]) {
      const row=submit("external-"+day);
      assert.equal(row.expectedWarrantyEndsOn,null);
      assert.equal(approve(row.id,`'${day}'`),day+"|"+end);
      assert.equal(effective(row.id),end);
    }
    const matched = submit("DC04203");
    assert.equal(JSON.parse(terms(matched.id)).warrantyEndsOn,"2027-11-20");
    assert.equal(approve(matched.id,"'2001-01-01'"),"2026-11-20|2027-11-20");
  });
  const staffRows = () => JSON.parse(pg.asUser("SELECT bizflow_warranty_page()")).rows;
  test("staff list, customer detail, home and export use one effective term and keep access gates", () => {
    const detail = JSON.parse(pg.asUser(`SELECT bizflow_customer_detail('${customer}')`));
    for (const rows of [staffRows(),detail.warranties]) {
      assert.deepEqual(rows.map(r=>[r.invoiceId,r.warrantyMonths,r.expiry]),[
        ["4202",12,"2027/11/19"],["4203",12,"2027/11/20"],["4204",12,"2027/11/21"]
      ]);
    }
    const home = JSON.parse(pg.asUser("SELECT bizflow_home_dashboard()"));
    assert.deepEqual(home.warranty_items.map(r=>r.date),["2027/11/19","2027/11/20","2027/11/21"]);
    assert.equal(pg.asUser("SELECT warranty_months,expiry FROM bizflow_warranty_rows WHERE invoice_id='4202'"),"12|2027-11-19");
    assert.equal(pg.asUser("SELECT warranty_months,expiry FROM bizflow_warranty_rows WHERE invoice_id='4201'"),"24|2028-11-18");
    assert.equal(pg.asUser("SELECT count(*) FROM bizflow_warranty_rows",nonstaff),"0");
    assert.deepEqual(JSON.parse(pg.asUser("SELECT bizflow_warranty_page()",nonstaff)).rows,[]);
    assert.throws(()=>sql("SET ROLE anon; SELECT bizflow_invoice_warranty_months('2026-11-19',24)"),/permission denied/);
    assert.throws(()=>pg.asUser("SELECT * FROM bizflow_app_invoice_lines('4202')"),/permission denied/);
  });
  test("lookup, confirmed products and Care share the calculated invoice expiry", () => {
    const owner=randomUUID(), phone="+85260000002";
    const orders=call(`bizflow_app_order_lookup('${phone}','${owner}',100)`).items;
    assert.equal(orders.find(o=>o.invoiceId==="4202").items[0].warrantyEndsOn,"2027-11-19");
    assert.deepEqual(call(`bizflow_app_product_confirm('${owner}','${phone}','4202',ARRAY[1])`).registered,[1]);
    assert.equal(call(`bizflow_app_my_products('${owner}','${phone}',100)`).items[0].warrantyEndsOn,"2027-11-19");
    assert.equal(call(`bizflow_app_care_list('${owner}','${phone}')`).items[0].baseEndsOn,"2027-11-19");
  });
  test("paid renewal uses the new base, then follows the latest paid period without capping it", () => {
    const renew = (day,months) => pg.asUser(`INSERT INTO warranty_renewals(id,invoice_id,product_id,months,paid_at)
      VALUES(gen_random_uuid(),'4204','${product}',${months},'${day}') RETURNING previous_end,new_end`);
    assert.equal(renew('2026-12-02',24),'2027-11-21|2028-12-02');
    const row=submit('DC04204');
    assert.equal(approve(row.id),'2026-11-21|2028-12-02');
    assert.equal(effective(row.id),'2028-12-02');
    assert.equal(lineEnd(4204),'2028-12-02');
    assert.equal(renew('2028-12-02',12),'2028-12-02|2029-12-02');
    assert.equal(lineEnd(4204),'2029-12-02');
    assert.equal(pg.asUser("SELECT warranty_months,expiry FROM bizflow_warranty_rows WHERE invoice_id='4204'"),'12|2029-12-02');
  });
  test("first free extension follows the new anniversary and recorded periods survive reapplication", () => {
    const id=oldReceipt.id;
    const owner=sql(`SELECT account_key FROM app_product_registrations WHERE id='${id}'`);
    const enrolled=call(`bizflow_app_care_submit('${owner}','+85260000001','${id}',true,'2028-01-31')`);
    assert.equal(enrolled.care.state,'pending');
    const eid=sql(`SELECT id FROM app_care_enrollments WHERE registration_id='${id}'`);
    const review=(action,kind) => JSON.parse(pg.asUser(`SELECT bizflow_app_care_review(
      '${eid}','${action}',${kind},NULL,NULL,'2028-01-31','fixture',NULL,NULL)`));
    assert.equal(review('join','NULL').error,undefined);
    assert.equal(review('period',"'first'").error,undefined);
    const periods=() => sql(`SELECT starts_on,ends_on FROM app_care_periods WHERE enrollment_id='${eid}'`);
    assert.equal(periods(),"2027-11-20|2028-01-31");
    sql(migration("146"));
    assert.equal(periods(),"2027-11-20|2028-01-31");
    const state = day => JSON.parse(service(`SELECT bizflow_app_care_state(e,r,'${day}') FROM app_care_enrollments e
      JOIN app_product_registrations r ON r.id=e.registration_id WHERE e.id='${eid}'`));
    assert.equal(state("2027-11-19").coveredUntil,"2027-11-19");
    assert.equal(state("2027-11-20").coveredUntil,"2028-01-31");
  });
} finally { pg.close(); }
