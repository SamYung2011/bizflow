import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBoundedReadPg } from "./test-support/bounded-read-pg.mjs";

const pg = createBoundedReadPg(fileURLToPath(new URL("../", import.meta.url)));
const migration = name => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");
const old = migration("132_honnmono_app_orders.sql"), next = migration("134_app_product_registrations.sql");
const phone = "'+85260000001'", a = "'00000000-0000-4000-8000-000000000001'", b = "'00000000-0000-4000-8000-000000000002'";
const json = expr => JSON.parse(pg.sql("SELECT " + expr));
const orders = (key, time) => json("bizflow_app_order_list(" + [phone,key,time].join(",") + ")");
const confirm = (key, invoice, positions=[1,2]) => json("bizflow_app_product_confirm(" + [key,phone,"'"+invoice+"'","ARRAY["+positions.join(",")+"]"].join(",") + ")").registered;
const list = key => json("bizflow_app_product_list("+key+","+phone+")");
const manual = (key, ref, submission=randomUUID(), kind="dc_adaptor", proof=null) => {
  const args = [key, phone, "'"+kind+"'", phone, "'2024-02-29'", "'online'", "'"+ref+"'", proof ? "'"+proof+"'" : "NULL", "'"+submission+"'"];
  return JSON.parse(pg.sql("SET ROLE service_role; SELECT bizflow_app_product_manual("+args.join(",")+")"));
};
const denied = "20000000-0000-0000-0000-000000000002";
let passed = 0;
function check(name, fn) { fn(); console.log("ok "+(++passed)+" - "+name); }

try {
  pg.sql("CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean); CREATE TABLE storage.objects(bucket_id text,name text); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; GRANT USAGE ON SCHEMA storage TO authenticated; GRANT SELECT ON storage.objects TO authenticated;");
  // The isolated schema has plain roles. Model Supabase service-role reads and RLS bypass for both invoker RPCs.
  pg.sql("ALTER ROLE service_role BYPASSRLS; GRANT SELECT ON products,invoices,customers,warranty_renewals TO service_role; GRANT UPDATE ON invoices TO service_role;");
  pg.sql(old);
  pg.sql("INSERT INTO products(id,name,warranty_months) VALUES ('c8048136-fd03-4577-9875-fcc4cd948913','DC Adaptor',12)");
  const charger = "11feeec0-f7d2-4d01-a99f-fc5cb6e4657c", magcar = "c41c2011-cba0-4580-b6ce-597874a9f38d";
  pg.sql(`INSERT INTO products(id,name) VALUES ('${charger}','home charger'), ('${magcar}','Magcar 3'),
    (gen_random_uuid(),'Magcar 2.0'), (gen_random_uuid(),'shipping')`);
  pg.sql("INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone) SELECT id,'INV-'||id,'2024-02-29',status,'[{\"name\":\"DC Adaptor\",\"qty\":2},{\"name\":\"shipping\"}]',"+phone+" FROM (VALUES ('A','Paid'),('B','Unpaid')) v(id,status)");
  const previous = orders(a,1)[0].items;
  pg.sql(next);
  const after = orders(a,1);
  check("categorized lines retain their warranty date; shipping is absent", () => {
    const paid = after.find(x => x.paid).items;
    assert.deepEqual(paid.map(x => x.warrantyEndsOn), [previous[0].warrantyEndsOn]);
    assert.deepEqual(paid.map(x => [x.position,x.kind,x.registered]), [[1,"dc_adaptor",false]]);
  });
  check("unpaid invoices appear without creating claims", () => {
    assert.equal(after.find(x => !x.paid).invoiceId,"B"); assert.equal(pg.sql("SELECT count(*) FROM app_order_claims"),"1");
  });
  check("only the current paid owner can register, once per position", () => {
    assert.deepEqual(confirm(b,"A"),[]); assert.deepEqual(confirm(a,"B"),[]);
    assert.deepEqual(confirm(a,"A",[2]),[]);
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE line_position=2"),"0");
    assert.deepEqual(confirm(a,"A"),[1]); assert.deepEqual(confirm(a,"A"),[]);
    assert.ok(orders(a,1).find(x => x.paid).items.every(x => x.registered));
  });
  check("six active choices follow the design and existing registrations survive rerunning 134", () => {
    pg.sql(next); assert.equal(list(a).length,1);
    assert.deepEqual(json("bizflow_app_product_kinds()").map(x => x.kind),["dc_adaptor","dc_adaptor_pro","ac_adaptor","d09","magcar_3","p023"]);
  });
  check("new verified owner receives the claim and the registration", () => {
    orders(b,2); assert.equal(list(a).length,0); assert.equal(list(b).length,1);
    assert.deepEqual(manual(a,"  inv-a "),{conflict:true});
  });
  check("disputing removes registrations and prevents confirming again", () => {
    assert.equal(pg.sql("SELECT bizflow_app_order_dispute('A',"+b+","+phone+")"),"t");
    assert.deepEqual(confirm(b,"A"),[]); assert.deepEqual(list(b),[]);
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE status='removed'"),"1");
  });
  check("charger and Magcar 3 are classified; manual choices exclude chargers and cover P023 for one year", () => {
    assert.equal(pg.sql("SELECT name_zh_hant,name_zh_hans,name_en,warranty_months,needs_connection,active FROM app_product_kinds WHERE kind='charger'"),
      "家用充電樁|家用充电桩|Home charger|24|f|f");
    assert.equal(pg.sql("SELECT app_product_kind FROM products WHERE id='"+charger+"'"), "charger");
    assert.equal(pg.sql("SELECT app_product_kind FROM products WHERE id='"+magcar+"'"), "magcar_3");
    assert.equal(pg.sql("SELECT warranty_months FROM app_product_kinds WHERE kind='magcar_3'"), "12");
    const pump = json("bizflow_app_product_manual("+b+","+phone+",'p023',"+phone+",'2026-01-31','online','pump',null,'"+randomUUID()+"')");
    assert.equal(pump.expectedWarrantyEndsOn, "2027-01-31");
    assert.equal(pg.sql("SELECT app_product_kind IS NULL FROM products WHERE name='Magcar 2.0'"), "t");
  });
  const submission = randomUUID();
  const reg=manual(a,"manual-A",submission,"dc_adaptor","first.pdf");
  check("same account and submission reuse one record and the original proof; another account is independent", () => {
    const retry=manual(a,"manual-A",submission,"dc_adaptor","retry.pdf");
    assert.deepEqual(retry,reg); assert.equal(retry.proofPath,"first.pdf");
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE submission_id='"+submission+"'"),"1");
    assert.notEqual(manual(b,"manual-A",submission).id,reg.id);
    assert.deepEqual(manual(a,"invalid",randomUUID(),"unknown"),{error:"invalid_kind"});
  });
  check("manual registration waits for review and clamps the date", () => {
    assert.equal(reg.status,"pending"); assert.equal(reg.expectedWarrantyEndsOn,"2026-02-28");
    assert.equal(list(a)[0].warrantyEndsOn,"2026-02-28");
    assert.equal(pg.asUser("SELECT r.expected_warranty_ends_on FROM app_product_registrations r WHERE id='"+reg.id+"'"),reg.expectedWarrantyEndsOn);
    assert.equal(JSON.parse(pg.sql("SET ROLE service_role; SELECT bizflow_app_product_list("+a+","+phone+")"))[0].warrantyEndsOn,reg.expectedWarrantyEndsOn);
    for (const role of ["authenticated","anon","service_role"]) {
      assert.equal(pg.sql("SELECT has_function_privilege('"+role+"','public.expected_warranty_ends_on(public.app_product_registrations)','execute')"),role === "anon" ? "f" : "t");
    }
  });
  pg.sql("INSERT INTO storage.objects VALUES('app-product-proofs','private.jpg')");
  check("nonstaff cannot read registrations or proof objects; authenticated staff can", () => {
    for (const table of ["app_product_registrations","storage.objects"]) {
      assert.equal(pg.asUser("SELECT count(*) FROM "+table,denied),"0");
      assert.ok(Number(pg.asUser("SELECT count(*) FROM "+table))>0);
    }
    assert.equal(pg.sql("SELECT public FROM storage.buckets WHERE id='app-product-proofs'"),"f");
  });
  check("reviewer can only decide pending manual rows, with expiry on approval", () => {
    const review=(id,status,expiry) => pg.asUser("UPDATE app_product_registrations SET reviewed_at=now(),reviewed_by=auth.uid(),status='"+status+"',warranty_ends_on="+expiry+" WHERE id='"+id+"' RETURNING status");
    assert.throws(()=>review(reg.id,"confirmed","NULL"),/check constraint/);
    assert.equal(review(reg.id,"confirmed","'2030-01-01'"),"confirmed");
    assert.equal(list(a)[0].warrantyEndsOn,"2030-01-01"); assert.equal(review(reg.id,"rejected","NULL"),"");
    assert.equal(manual(a,"manual-A",submission).status,"confirmed");
    const other=manual(a,"manual-B");assert.equal(review(other.id,"rejected","NULL"),"rejected");
    assert.equal(pg.asUser("UPDATE app_product_registrations SET status='rejected',reviewed_at=now(),reviewed_by=auth.uid() WHERE source='order' RETURNING id"),"");
    assert.throws(()=>pg.asUser("UPDATE app_product_registrations SET account_key="+b),/permission denied/);
  });
  check("private RPCs cannot be invoked by staff or guests", () => {
    const functions = [
      "public.bizflow_app_product_kinds()", "public.bizflow_app_product_list(uuid,text)",
      "public.bizflow_app_product_manual(uuid,text,text,text,date,text,text,text,uuid)",
    ];
    for (const signature of functions) {
      assert.equal(pg.sql("SELECT prosecdef FROM pg_proc WHERE oid='"+signature+"'::regprocedure"), "f");
      for (const role of ["authenticated","anon","service_role"]) {
        assert.equal(pg.sql("SELECT has_function_privilege('"+role+"','"+signature+"','execute')"), role === "service_role" ? "t" : "f");
      }
    }
  });
  check("removing an invoice preserves a removed audit record and leaves no active registration", () => {
    pg.sql("INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone) SELECT 'deleted-test','INV-deleted',date,status,items,app_order_phone FROM invoices WHERE id='A'");
    orders(b, 5);
    const registered = json("bizflow_app_product_confirm(" + b + "," + phone + ",'deleted-test',ARRAY[1])");
    assert.deepEqual(registered.registered, [1]);
    pg.sql("DELETE FROM invoices WHERE id='deleted-test'");
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE source='order' AND status='removed' AND invoice_id IS NULL AND line_position=1"), "1");
  });
  check("my products claims fresh paid invoices and returns each unregistered product line once", () => {
    const before = orders(b,5);
    const activate = migration("135_app_my_products.sql");
    pg.sql(activate); pg.sql(activate);
    assert.deepEqual(orders(b,5),before);
    pg.sql("INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone) SELECT 'Q4','91001',date,status,items,app_order_phone FROM invoices WHERE id='A'");
    const myProducts = () => JSON.parse(pg.sql("SET ROLE service_role; SELECT bizflow_app_my_products("+b+","+phone+",5)"));
    const fresh=myProducts();
    assert.deepEqual(fresh.newPurchases.filter(x=>x.invoiceId==="Q4").map(x=>[x.name,x.position]),[["DC Adaptor",1]]);
    assert.equal(pg.sql("SELECT account_key FROM app_order_claims WHERE invoice_id='Q4'"),b.slice(1,-1));
    assert.deepEqual(confirm(b,"Q4",[1]),[1]);
    const saved=myProducts();
    assert.ok(!saved.newPurchases.some(x=>x.invoiceId==="Q4"));
    assert.equal(saved.items.find(x=>x.invoiceId==="Q4").invoiceNumber,"91001");
    assert.ok(saved.items.some(x=>x.source==="manual" && x.invoiceId===null && x.orderRef==="manual-A"));
    for (const role of ["anon","authenticated"]) {
      for (const fn of ["bizflow_app_my_products("+b+","+phone+",5)","bizflow_app_line_registered('Q4',1)"])
        assert.throws(()=>pg.sql("SET ROLE "+role+"; SELECT "+fn),/permission denied/);
    }
  });
  check("invoice document requires a live paid claim with both phone numbers", () => {
    const customer = randomUUID();
    pg.sql("INSERT INTO customers (id,name) VALUES ('"+customer+"','Invoice fixture')");
    pg.sql("UPDATE invoices SET customer_id='"+customer+"' WHERE id='Q4'");
    const doc = (key, num, inv) => pg.sql("SET ROLE service_role; SELECT bizflow_app_invoice_document("+[key,num,"'"+inv+"'"].join(",")+")");
    const row = JSON.parse(doc(b, phone, "Q4"));
    assert.equal(row.invoice.id, "Q4"); assert.equal(row.customer.name,"Invoice fixture");
    assert.equal(doc(a,phone,"Q4"),""); assert.equal(doc(b,phone,"B"),""); assert.equal(doc(b,phone,"A"),"");
    pg.sql("UPDATE invoices SET app_order_phone='+85260000002' WHERE id='Q4'");
    assert.equal(doc(b,phone,"Q4"),""); assert.equal(doc(b,"'+85260000002'","Q4"),"");
    for (const role of ["anon","authenticated"]) for (const rpc of ["invoice_document","invoice_owned"]) {
      assert.throws(()=>pg.sql("SET ROLE "+role+"; SELECT bizflow_app_"+rpc+"("+b+","+phone+",'Q4')"),/permission denied/);
    }
  });
  console.log("PRODUCT_REGISTRATION_PG="+passed+"/"+passed);
} finally { pg.close(); }
