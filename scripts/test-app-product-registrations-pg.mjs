import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBoundedReadPg } from "./test-support/bounded-read-pg.mjs";

const pg = createBoundedReadPg(fileURLToPath(new URL("../", import.meta.url)));
const migration = name => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");
const old = migration("132_honnmono_app_orders.sql"), next = migration("134_app_product_registrations.sql");
const phone = "'+85260000001'", a = "'00000000-0000-4000-8000-000000000001'", b = "'00000000-0000-4000-8000-000000000002'";
const json = expr => JSON.parse(pg.sql("SELECT " + expr));
const orders = (key, time) => json("bizflow_app_order_list(" + [phone,key,time].join(",") + ")");
const confirm = (key, invoice) => json("bizflow_app_product_confirm(" + [key,phone,"'"+invoice+"'","ARRAY[1,2]"].join(",") + ")").registered;
const list = key => json("bizflow_app_product_list("+key+","+phone+")");
const manual = (key, ref) => json("bizflow_app_product_manual("+key+","+phone+",'dc_adaptor',"+phone+",'2024-02-29','online','"+ref+"',null)");
const denied = "20000000-0000-0000-0000-000000000002";
let passed = 0;
function check(name, fn) { fn(); console.log("ok "+(++passed)+" - "+name); }

try {
  pg.sql("CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean); CREATE TABLE storage.objects(bucket_id text,name text); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; GRANT USAGE ON SCHEMA storage TO authenticated; GRANT SELECT ON storage.objects TO authenticated;");
  pg.sql(old);
  pg.sql("INSERT INTO products(id,name,warranty_months) VALUES ('c8048136-fd03-4577-9875-fcc4cd948913','DC Adaptor',12)");
  pg.sql("INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone) SELECT id,'INV-'||id,'2024-02-29',status,'[{\"name\":\"DC Adaptor\",\"qty\":2},{\"name\":\"shipping\"}]',"+phone+" FROM (VALUES ('A','Paid'),('B','Unpaid')) v(id,status)");
  const previous = orders(a,1)[0].items;
  pg.sql(next);
  const after = orders(a,1);
  check("paid warranty dates match migration 132, including an excluded line", () => {
    const paid = after.find(x => x.paid).items;
    assert.deepEqual(paid.map(x => x.warrantyEndsOn), previous.map(x => x.warrantyEndsOn));
    assert.deepEqual(paid.map(x => [x.position,x.kind,x.registered]), [[1,"dc_adaptor",false],[2,null,false]]);
  });
  check("unpaid invoices appear without creating claims", () => {
    assert.equal(after.find(x => !x.paid).invoiceId,"B"); assert.equal(pg.sql("SELECT count(*) FROM app_order_claims"),"1");
  });
  check("only the current paid owner can register, once per position", () => {
    assert.deepEqual(confirm(b,"A"),[]); assert.deepEqual(confirm(a,"B"),[]);
    assert.deepEqual(confirm(a,"A"),[1,2]); assert.deepEqual(confirm(a,"A"),[]);
    assert.ok(orders(a,1).find(x => x.paid).items.every(x => x.registered));
  });
  check("six active choices follow the design and existing registrations survive rerunning 134", () => {
    pg.sql(next); assert.equal(list(a).length,2);
    assert.deepEqual(json("bizflow_app_product_kinds()").map(x => x.kind),["dc_adaptor","dc_adaptor_pro","ac_adaptor","d09","magcar_3","p023"]);
  });
  check("new verified owner receives the claim and both registrations", () => {
    orders(b,2); assert.equal(list(a).length,0); assert.equal(list(b).length,2);
    assert.deepEqual(manual(a,"  inv-a "),{conflict:true});
  });
  check("disputing removes registrations and prevents confirming again", () => {
    assert.equal(pg.sql("SELECT bizflow_app_order_dispute('A',"+b+","+phone+")"),"t");
    assert.deepEqual(confirm(b,"A"),[]); assert.deepEqual(list(b),[]);
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE status='removed'"),"2");
  });
  const reg=manual(a,"manual-A");
  check("manual registration waits for review and clamps the date", () => {
    assert.equal(reg.status,"pending"); assert.equal(reg.expectedWarrantyEndsOn,"2026-02-28");
    assert.equal(list(a)[0].warrantyEndsOn,"2026-02-28");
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
    const other=manual(a,"manual-B");assert.equal(review(other.id,"rejected","NULL"),"rejected");
    assert.equal(pg.asUser("UPDATE app_product_registrations SET status='rejected',reviewed_at=now(),reviewed_by=auth.uid() WHERE source='order' RETURNING id"),"");
    assert.throws(()=>pg.asUser("UPDATE app_product_registrations SET account_key="+b),/permission denied/);
  });
  check("private RPCs cannot be invoked by staff or guests", () => {
    for(const role of ["authenticated","anon"]) assert.equal(pg.sql("SELECT has_function_privilege('"+role+"','public.bizflow_app_product_kinds()','execute')"),"f");
  });
  check("removing an invoice preserves a removed audit record and leaves no active registration", () => {
    pg.sql("INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone) SELECT 'deleted-test','INV-deleted',date,status,items,app_order_phone FROM invoices WHERE id='A'");
    orders(b, 5);
    const registered = json("bizflow_app_product_confirm(" + b + "," + phone + ",'deleted-test',ARRAY[1])");
    assert.deepEqual(registered.registered, [1]);
    pg.sql("DELETE FROM invoices WHERE id='deleted-test'");
    assert.equal(pg.sql("SELECT count(*) FROM app_product_registrations WHERE source='order' AND status='removed' AND invoice_id IS NULL AND line_position=1"), "1");
  });
  console.log("PRODUCT_REGISTRATION_PG="+passed+"/"+passed);
} finally { pg.close(); }
