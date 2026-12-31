import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:"playwright");
const server=await createServer({configFile:false,envFile:false,server:{host:"127.0.0.1",port:0},plugins:[{
  name:"staff-fixture",configureServer(s){s.middlewares.use("/care-test",(req,res)=>{
    res.setHeader("Content-Type","text/html; charset=utf-8");
    res.end(`<meta charset=utf-8><script type=module>
      import "/root-site/components/app-care-review.js";
      window.writes=[];window.reads=[];window.periodError="overlap";
      const row={id:"fixture",name:"DC Adaptor Pro",phone:"+85260000001",orderRef:"91001",purchaseDate:"2026-01-31",care:{baseEndsOn:"2027-02-15",northboundUntil:"2027-03-31"},periods:[]};
      const el=document.createElement("app-care-review");
      el.client={rpc:async(name,args)=>{if(name==="bizflow_app_care_queue"){reads.push(args.p_joined);return {data:[row]};}
        writes.push([name,args]);return {data:args.p_action==="period"?{error:window.periodError}:{}};}};
      document.body.append(el);
    </script>`);
  });}
}]});
await server.listen();
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
  const p=await browser.newPage();
  await p.goto(server.resolvedUrls.local[0]+"care-test");await p.getByText("DC Adaptor Pro").waitFor();
  await p.getByText("2027-02-15",{exact:false}).waitFor();
  if(process.env.SHOTS_DIR)await p.screenshot({path:process.env.SHOTS_DIR+"/bizflow-care.png"});
  for(const [action,title] of [["join","確認加入"],["period","確認保障期"],["help","暫不確認"]]){
    if(action==="period"){
      assert.equal(await p.locator('[name=start]').isDisabled(),true);
      await p.locator('[name=kind]').selectOption("annual");await p.locator('[name=start]').fill("2027-04-01");
      await p.locator('[name=end]').fill("2028-03-31");await p.locator('[name=evidence]').fill("approved case");
    }
    if(action==="help")await p.locator('[name=note]').fill("verify date");
    await p.getByRole("button",{name:title,exact:true}).click();
    await p.waitForFunction(a=>window.writes.some(([,x])=>x.p_action===a),action);
    const [name,args]=await p.evaluate(()=>window.writes.at(-1));
    assert.equal(name,"bizflow_app_care_review");assert.deepEqual(args,{p_enrollment_id:"fixture",p_action:action,
      p_kind:action==="period"?"annual":null,p_starts_on:action==="period"?"2027-04-01":null,p_ends_on:action==="period"?"2028-03-31":null,
      p_northbound_until:action==="period"?"2027-03-31":null,p_evidence:action==="period"?"approved case":null,p_fee_note:null,p_note:action==="help"?"verify date":null});
    if(action==="period")await p.getByText("與已確認期間重疊",{exact:true}).waitFor();
    console.log("ok staff "+action);
  }
  assert.equal(await p.evaluate(()=>writes.length),3);
  // The RPC owns validation. An empty control must reach it as null.
  const confirm=p.getByRole("button",{name:"確認保障期",exact:true});
  await p.locator('[name=kind]').selectOption("reactivation");
  for(const [field,key,message] of [
    ["start","invalid_date","請核對日期"],
    ["evidence","evidence_required","請填北上單號或說明"],
    ["fee","fee_note_required","請填收費或豁免"],
  ]){
    await p.locator('[name=start]').fill(field==="start"?"":"2027-04-01");
    await p.locator('[name=end]').fill("2028-03-31");
    await p.locator('[name=evidence]').fill(field==="evidence"?"":"approved case");
    await p.locator('[name=fee]').fill(field==="fee"?"":"waived");
    const before=await p.evaluate(error=>{window.periodError=error;return writes.length;},key);
    await confirm.click();
    assert.equal(await p.evaluate(()=>writes.length),before+1);
    const [name,args]=await p.evaluate(()=>writes.at(-1));
    assert.equal(name,"bizflow_app_care_review");
    assert.equal(args.p_action,"period");
    assert.equal(args.p_kind,"reactivation");
    assert.equal(args[{start:"p_starts_on",evidence:"p_evidence",fee:"p_fee_note"}[field]],null);
    await p.getByRole("alert").filter({hasText:message}).waitFor();
    assert.equal(await p.getByRole("alert").textContent(),message);
    if(process.env.SHOTS_DIR)await p.screenshot({path:process.env.SHOTS_DIR+"/bizflow-"+key+".png"});
    console.log("ok blank "+field+" submitted once, RPC "+key+" displayed as "+message);
  }
  await p.getByRole("checkbox").check();
  await p.waitForFunction(()=>reads.at(-1)===true);console.log("ok confirmed products queue");
  await p.evaluate(() => {
    document.querySelector("app-care-review").client.rpc = async () => ({ error: new Error("fixture") });
  });
  await p.getByRole("button", { name: "重新整理" }).click();
  await p.getByRole("alert").filter({ hasText: "無法載入" }).waitFor();
  await p.evaluate(() => {
    document.querySelector("app-care-review").client.rpc = async () => ({ data: [] });
  });
  await p.getByRole("button", { name: "重新整理" }).click();
  await p.getByText("暫無已加入的產品").waitFor();
  await p.getByRole("checkbox").uncheck();
  await p.getByText("暫無待確認的延保申請").waitFor();
  await p.getByRole("heading", { name: "App 免費延保待確認 (0)" }).waitFor();
  console.log("ok queue count, empty, error and retry");
}finally{await browser.close();await server.close();}
