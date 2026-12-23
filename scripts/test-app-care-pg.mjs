import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createBoundedReadPg } from "./test-support/bounded-read-pg.mjs";

const pg = createBoundedReadPg(fileURLToPath(new URL("../",import.meta.url)));
const q = v => v == null ? "NULL" : "'"+String(v).replaceAll("'","''")+"'";
const phone = "+85260000001", owner = randomUUID();
const rpc = (name,args) => "SELECT public.bizflow_app_care_"+name+"("+args.map(q).join(",")+")";
const api = (name,...args) => JSON.parse(pg.sql("SET ROLE service_role; "+rpc(name,args)));
const products = account => JSON.parse(pg.sql("SET ROLE service_role; SELECT bizflow_app_product_list("+q(account)+","+q(phone)+")"));
const count = table => Number(pg.sql("SELECT count(*) FROM public.app_care_"+table));
const send = (id,until="2027-03-31",opt=true,account=owner) => api("submit",account,phone,id,opt,until);
const enrollment = id => pg.sql("SELECT id FROM app_care_enrollments WHERE registration_id="+q(id));
const review = (id,action,kind=null,start=null,end=null,until=null,fee=null,evidence="approved case") =>
  JSON.parse(pg.asUser(rpc("review",[enrollment(id),action,kind,start,end,until,evidence,fee,null])));
const state = (id,day) => JSON.parse(pg.sql("SELECT bizflow_app_care_state(e,r,"+q(day)+") FROM app_product_registrations r LEFT JOIN app_care_enrollments e ON e.registration_id=r.id WHERE r.id="+q(id)));
function product(account=owner,kind="dc_adaptor",end="2027-02-15",status="confirmed"){
  const id=randomUUID();
  pg.sql("INSERT INTO app_product_registrations(id,account_key,account_phone,source,kind,product_name,purchase_date,status,warranty_ends_on,channel) VALUES("+
    [id,account,phone,"manual",kind,"My product","2026-01-31",status,end,"online"].map(q).join(",")+")");
  return id;
}
const join=id=>review(id,"join");
const first=(id,end)=>review(id,"period","first",null,null,end);
const annual=(id,start,end)=>review(id,"period","annual",start,end,end);
const clock=day=>pg.sql("CREATE OR REPLACE FUNCTION public.bizflow_app_care_today() RETURNS date LANGUAGE sql STABLE SET search_path='' AS $$ SELECT DATE "+q(day)+" $$");
let passed=0;
function test(name,fn){fn();console.log("ok "+(++passed)+" - "+name);}
try {
  pg.sql("CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean); CREATE TABLE storage.objects(bucket_id text,name text); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; GRANT USAGE ON SCHEMA storage TO authenticated; GRANT SELECT ON storage.objects TO authenticated; ALTER ROLE service_role BYPASSRLS; GRANT SELECT ON products,invoices,customers,warranty_renewals TO service_role; GRANT UPDATE ON invoices TO service_role;");
  const folder=new URL("../migrations/",import.meta.url);
  for(const n of ["132","133","134","135","136"]){
    if(n==="134") pg.sql("INSERT INTO products(id,name,warranty_months) VALUES ('c8048136-fd03-4577-9875-fcc4cd948913','DC Adaptor',12)");
    const file=readdirSync(folder).find(x=>x.startsWith(n+"_"));pg.sql(readFileSync(new URL(file,folder),"utf8"));console.log("applied "+file);
  }
  clock("2026-12-06");
  const A=product(),other=randomUUID();
  test("A: confirmation and first and annual periods",()=>{
    assert.equal(send(A).care.state,"pending");assert.equal(count("periods"),0);
    assert.equal(join(A).care.state,"joined_base");
    assert.equal(first(A,null).error,"invalid_date");
    first(A,"2027-03-31");
    const s=state(A,"2026-12-06");assert.equal(s.state,"active_next");assert.equal(s.coveredUntil,"2027-02-15");assert.equal(s.nextPeriod.startsOn,"2027-02-16");
    assert.equal(state(A,"2027-02-16").coveredUntil,"2027-03-31");assert.equal(state(A,"2027-02-16").state,"active");
  });
  test("no annual renewal: expired with last real end",()=>{
    assert.equal(state(A,"2027-04-01").state,"expired");assert.equal(state(A,"2027-04-01").lastEndedOn,"2027-03-31");
    assert.equal(annual(A,"2027-04-01","2028-03-31").care.periods.length,2);assert.equal(state(A,"2027-03-15").state,"active_next");
    assert.equal(state(A,"2027-04-01").currentPeriod.kind,"annual");assert.equal(count("periods"),2);
  });
  for(const [tag,date] of [["B","2027-10-15"],["C","2027-03-31"]])test(tag+": existing basic warranty is retained",()=>{
    const acct=randomUUID(),id=product(acct,"dc_adaptor",date);send(id,undefined,true,acct);join(id);
    assert.equal(first(id,"2027-03-31").error,"no_tail");assert.equal(state(id,"2026-12-06").state,"joined_base");assert.equal(count("periods"),2);
  });
  test("D: expired base, reactivation and waiver",()=>{
    const id=product(other,"dc_adaptor","2026-10-01");send(id,undefined,true,other);join(id);
    assert.equal(state(id,"2026-12-06").state,"base_expired");assert.equal(first(id,"2027-03-31").error,"base_expired");
    assert.equal(review(id,"period","reactivation","2026-12-06","2027-03-01").error,"fee_note_required");
    assert.equal(review(id,"period","reactivation","2026-12-06","2027-03-01",null,"waived").care.currentPeriod.kind,"reactivation");
    assert.equal(state(id,"2026-12-05").coveredUntil,null);
  });
  test("E: a gap between two periods",()=>{
    const acct=randomUUID(),id=product(acct);send(id,undefined,true,acct);join(id);first(id,"2027-03-31");annual(id,"2027-04-15","2028-04-14");
    assert.equal(state(id,"2027-04-06").state,"gap");assert.equal(state(id,"2027-04-06").coveredUntil,null);assert.equal(state(id,"2027-04-15").state,"active");
  });
  test("both quotas at submission and staff confirmation",()=>{
    const pro=product(owner,"dc_adaptor_pro"),another=product(),extraPro=product(owner,"dc_adaptor_pro");
    let n=count("submissions");assert.deepEqual(send(another),{error:"quota",scope:"series"});assert.equal(count("submissions"),n);
    send(pro);send(extraPro);join(pro);assert.deepEqual(join(extraPro),{error:"quota",scope:"account"});
    n=count("submissions");assert.deepEqual(send(another),{error:"quota",scope:"account"});assert.equal(count("submissions"),n);assert.equal(send(A).quota.used,2);
  });
  test("only the current owner and eligible products appear",()=>{
    const m=product(owner,"magcar_3");assert.equal(send(m).error,"not_found");assert.equal(send(A,undefined,true,other).error,"not_found");
    assert.equal(api("stop",owner,"+85260000009",A).error,"not_found");assert.ok(!api("list",owner,phone).items.some(i=>i.registrationId===m));
  });
  test("decline, opt back in, help and stop",()=>{
    const acct=randomUUID(),id=product(acct);
    assert.equal(state(id,"2026-12-06").invite,true);assert.equal(send(id,null,false,acct).care.state,"declined");
    assert.equal(state(id,"2026-12-06").inviteStopped,true);assert.equal(send(id,null,true,acct).care.state,"missing_date");
    const pending=send(id,undefined,true,acct);assert.equal(pending.care.state,"pending");assert.equal(pending.care.inviteStopped,false);
    assert.equal(review(id,"help").care.state,"needs_help");const p=state(A,"2027-02-16").periods;
    assert.equal(api("stop",owner,phone,A).care.inviteStopped,true);assert.deepEqual(state(A,"2027-02-16").periods,p);
  });
  test("new proposed date leaves active periods intact",()=>{
    clock("2027-04-15");const n=count("submissions"),before=state(A,"2027-04-15");
    const after=send(A,"2027-09-10").care;assert.equal(after.state,"active");assert.deepEqual(after.periods,before.periods);
    assert.equal(after.northboundUntil,"2027-09-10");assert.equal(count("submissions"),n+1);
  });
  test("year cap, overlap, duplicate and evidence",()=>{
    const n=count("periods");assert.equal(annual(A,"2027-04-01","2028-04-01").error,"too_long");
    assert.equal(annual(A,"2027-05-01","2027-05-15").error,"overlap");assert.equal(annual(A,"2027-04-01","2028-03-31").error,"overlap");
    assert.equal(review(A,"period","annual","2028-04-01","2029-03-31",null,null," ").error,"evidence_required");assert.equal(count("periods"),n);
  });
  test("staff gate, queue and immutable periods",()=>{
    const denied="20000000-0000-0000-0000-000000000002";assert.throws(()=>pg.asUser(rpc("review",[enrollment(A),"help",null,null,null,null,null,null,null]),denied),/permission denied/);
    assert.equal(pg.asUser("SELECT count(*) FROM bizflow_app_care_queue(true)",denied),"0");
    assert.ok(Number(pg.asUser("SELECT count(*) FROM bizflow_app_care_queue(true)"))>=1);
    for(const s of ["UPDATE app_care_periods SET evidence='x'","DELETE FROM app_care_periods"])assert.throws(()=>pg.asUser(s),/permission denied/);
    for (const grant of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      for (const table of ["app_care_enrollments", "app_care_submissions"]) {
        assert.equal(pg.sql(`SELECT has_table_privilege('service_role','${table}','${grant}')`), "t");
      }
    }
    for (const [grant, expected] of [["SELECT","t"], ["INSERT","t"], ["UPDATE","f"], ["DELETE","f"], ["TRUNCATE","f"]]) {
      assert.equal(pg.sql(`SELECT has_table_privilege('service_role','app_care_periods','${grant}')`), expected);
    }
  });
  test("legacy product fields and independent extended end",()=>{
    const item=products(owner).find(i=>i.id===A);
    const {careEligible,careCoveredUntil,...old}=item;assert.equal(careEligible,true);assert.equal(careCoveredUntil,"2028-03-31");
    assert.deepEqual(old,{id:A,source:"manual",kind:"dc_adaptor",productName:"My product",needsConnection:false,status:"confirmed",purchaseDate:"2026-01-31",warrantyEndsOn:"2027-02-15",invoiceId:null,invoiceNumber:null,orderRef:null,channel:"online"});
  });
  function registerInvoice(invoiceId,number) {
    const buyer=randomUUID();
    pg.sql(`INSERT INTO invoices(id,invoice_number,date,status,items,app_order_phone)
      VALUES (${q(invoiceId)},${q(number)},'2026-01-31','Paid','[{"name":"DC Adaptor","qty":1}]',${q(phone)})`);
    pg.sql("SELECT bizflow_app_order_list("+[q(phone),q(buyer),1].join(",")+")");
    const confirmed=JSON.parse(pg.sql("SET ROLE service_role; SELECT bizflow_app_product_confirm("+q(buyer)+","+q(phone)+","+q(invoiceId)+",ARRAY[1])"));
    assert.deepEqual(confirmed.registered,[1]);
    return buyer;
  }
  test("paid invoice warranty matches the live invoice line; losing the claim withdraws access",()=>{
    const buyer=registerInvoice("Q5-invoice","91081");
    const value=api("list",buyer,phone).items[0];
    const end=pg.sql("SELECT warranty_ends_on FROM bizflow_app_invoice_lines('Q5-invoice') WHERE position=1");
    assert.ok(end);assert.equal(value.care.baseEndsOn,end);assert.equal(value.invoiceNumber,"91081");
    assert.equal(value.purchaseDate,"2026-01-31");
    pg.sql("UPDATE invoices SET app_order_phone='+85260000002' WHERE id='Q5-invoice'");
    assert.deepEqual(api("list",buyer,phone).items,[]);
    assert.equal(send(value.registrationId,"2027-01-31",true,buyer).error,"not_found");
  });
  test("product eligibility and Care ownership follow the same invoice payment status",()=>{
    const buyer=registerInvoice("Q5-payment","91082");
    const [paid]=products(buyer);
    assert.equal(paid.careEligible,true);
    assert.deepEqual(api("list",buyer,phone).items.map(i=>i.registrationId),[paid.id]);
    pg.sql("UPDATE invoices SET status='Unpaid' WHERE id='Q5-payment'");
    const [unpaid]=products(buyer);
    assert.equal(unpaid.id,paid.id);
    assert.equal(unpaid.careEligible,false);
    assert.deepEqual(api("list",buyer,phone).items,[]);
  });
  test("invalid date and pending product",()=>{
    const acct=randomUUID(),id=product(acct,"dc_adaptor",null,"pending"),n=count("submissions");assert.equal(send(id,"2050-01-01",true,acct).error,"invalid_date");
    assert.equal(count("submissions"),n);send(id,"2027-05-01",true,acct);assert.equal(join(id).error,"registration_pending");
  });
  test("A: active first period excludes the upcoming annual period on 2027-03-15",()=>{
    clock("2027-03-15");
    const care=state(A,"2027-03-15");
    assert.equal(care.state,"active_next");
    assert.equal(care.coveredUntil,"2027-03-31");
    assert.equal(care.nextPeriod.kind,"annual");
    const covered=pg.sql(`SET ROLE service_role; SELECT item->>'careCoveredUntil'
      FROM jsonb_array_elements(bizflow_app_product_list(${q(owner)},${q(phone)})) item WHERE item->>'id'=${q(A)}`);
    assert.equal(covered,"2027-03-31");
  });
} finally {pg.close();}
