import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { selectAssistUser } from './northbound-assist-ui.mjs';
const moduleName = process.env.PLAYWRIGHT_MODULE;
const { chromium } = await import(moduleName ? pathToFileURL(moduleName).href : 'playwright');
const output = process.env.EVIDENCE_DIR || '/tmp/tg5-c-1019'; await mkdir(output, { recursive: true });
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:5199';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-HK' });
context.setDefaultTimeout(10000);
const errors = [], external = [];
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === origin || ['data:','blob:'].includes(url.protocol)) return route.continue();
  external.push(url.origin); return route.abort();
});
await context.addInitScript(() => localStorage.setItem('bizflow-lang', new URLSearchParams(location.search).get('lang') || 'zh'));
const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
let checks = 0;
const check = (name, assertion) => { assertion(); console.log(`UI ${++checks}: ${name}`); };
const screenshot = name => page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
try {
  await page.goto(`${origin}/scripts/tg5-c-preview.html`);
  await page.locator('.support-conversation').filter({hasText:'Alex Chan'}).click();
  await page.locator('.customer-name-button').click();
  const drawer = page.getByRole('dialog', { name:'客戶檔案' });
  await drawer.getByText('HM-CS-000006', {exact:false}).waitFor();
  const text = await drawer.innerText();
  check('profile shows seven sections and local account/device/case content', () => {
    for (const value of ['基本資料','歷史對話','車輛','手機與 App','轉插','保險','港車北上','DEMO-VIN-000051','HK-DEMO-0021','HM-NB-000071','最近上線']) assert(text.includes(value),value);
    assert(!text.includes('在線')); assert(!text.includes('token'));
  });
  await screenshot('c4-customer-drawer');
  await drawer.locator('.customer-history').filter({hasText:'HM-CS-000006'}).click();
  await page.getByText('The receipt has been corrected. Thank you, Alex.').waitFor();
  const closedText = await page.locator('.support-closed').innerText();
  const drawerCount = await page.locator('.customer-drawer').count();
  check('history switches actual thread and closed composer is read only', () => { assert.equal(drawerCount,0); assert(closedText.includes('此會話已結束')); });
  await screenshot('c4-history-closed');
  await page.locator('.customer-name-button').click();await drawer.waitFor();await page.keyboard.press('Escape');
  assert.equal(await drawer.count(),0);
  const focused = await page.evaluate(()=>document.activeElement.className);
  check('drawer Escape restores header focus',()=>assert.equal(focused,'customer-name-button'));

  await page.goto(`${origin}/scripts/tg5-c-preview.html?view=assist`);
  await page.getByRole('button',{name:'代客建檔',exact:true}).click();
  await selectAssistUser(page, 'Alex Chan', 'Alex');
  await page.getByRole('button',{name:'建立草稿'}).waitFor();
  const identities = await page.locator('.assist-users').innerText();
  check('search shows identity and appmodel before creating customer draft',()=>{assert(identities.includes('honnmono-hk'));assert(identities.includes('alex@example.test'));});
  await screenshot('c5-search-user');
  await page.getByRole('button',{name:'建立草稿'}).click();
  await page.getByRole('button',{name:'返回搜尋',exact:true}).click();
  await page.getByRole('button',{name:'建立草稿'}).click();
  await page.getByRole('status').getByText('此使用者已有草稿').waitFor();
  const resumed = await page.locator('.assist-context').innerText();
  check('existing draft reopens the same case with a translated notice',()=>assert(resumed.includes('HM-NB-000900')));
  await page.getByLabel('香港聯絡地址',{exact:true}).fill('九龍彌敦道 101 號');
  await page.getByLabel('香港身份證號碼',{exact:true}).fill('TEST-ID');
  await page.getByLabel('回鄉證號碼',{exact:true}).fill('TEST-PERMIT');
  await page.getByLabel('車牌',{exact:true}).fill('AB 1234');
  await page.getByLabel('車輛顏色',{exact:true}).fill('白色');
  await page.getByLabel('司機模式',{exact:true}).selectOption('0+2');
  await page.getByLabel('指定司機 1',{exact:true}).fill('Alex Chan');
  await page.getByLabel('指定司機 2',{exact:true}).fill('Chris Chan');
  for (const [i, driver] of (await page.locator('.assist-driver').all()).entries()) {
    await driver.getByLabel('司機香港電話').fill('6600300'+i);
    await driver.getByLabel('司機香港住址').fill('Test address '+i);
  }
  const carOptions = await page.getByLabel('使用者名下車輛').locator('option').allTextContents();
  check('form only offers customer-owned vehicle and two driver names',()=>assert.deepEqual(carOptions,['請選擇','AB 1234 · BYD · Seal']));
  await screenshot('c5-customer-form');
  await page.getByRole('button',{name:'儲存並上傳文件'}).click();
  await page.getByRole('button',{name:'預覽申請',exact:true}).click();
  await page.getByRole('button',{name:'代提交申請',exact:true}).click();
  await page.getByRole('alert').getByText('請補齊以下項目').waitFor();
  const missing = await page.getByRole('alert').innerText();
  check('422 lists only required pages with translated names',()=>{
    for (const key of ['車輛牌簿正面','中國駕駛執照 · 正頁','回鄉證 · 反面','指定司機 2 · Chris Chan · 香港身份證 · 正面']) assert(missing.includes(key),key);
    assert.doesNotMatch(missing, /司機聲明書|驗車紙|\[object Object\]/);
  });
  await screenshot('c5-missing-items');
  await page.getByRole('button',{name:'返回文件上傳'}).click();
  const pdf = {name:'proof.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nlocal fixture')};
  const png = await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=3200;canvas.height=1800;const ctx=canvas.getContext('2d');ctx.fillStyle='#eaf0fc';ctx.fillRect(0,0,3200,1800);ctx.fillStyle='#334777';ctx.font='160px sans-serif';ctx.fillText('AB 1234 · LOCAL FIXTURE',200,900);return canvas.toDataURL('image/png').split(',')[1];});
  const photo = {name:'vehicle.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')};
  const cards = page.locator('.assist-upload-kind');
  await cards.first().waitFor();
  assert.equal(await cards.count(),22);
  for(const card of await cards.all()) {
    const label = await card.locator('label strong').innerText();
    if (label === '香港驗車紙' || label === '司機聲明書') continue;
    await card.locator('input').setInputFiles(label==='車輛牌簿正面'?photo:pdf);
    await card.getByText(label==='車輛牌簿正面'?'vehicle.jpg':'proof.pdf',{exact:true}).waitFor();
    await card.locator('input:enabled').waitFor();
  }
  await screenshot('c5-upload-files');
  await page.getByRole('button',{name:'預覽申請',exact:true}).click();
  await page.getByRole('heading',{name:'申請人',exact:true}).waitFor();
  const preview = await page.locator('.nb-detail').innerText();
  check('preview shows owner and both drivers with their saved contacts and required pages',()=>{
    for(const key of ['九龍彌敦道 101 號','TEST-ID','TEST-PERMIT','Chris Chan','AB 1234','66003001','Test address 1','指定司機 2 · Chris Chan · 香港身份證 · 反面']) assert(preview.includes(key),key);
  });
  assert.equal(await page.locator('.nb-detail .nb-doc').count(),19);
  assert.equal(await page.getByRole('button',{name:'儲存階段'}).count(),0);
  await screenshot('c5-upload-preview');
  await page.getByRole('button',{name:'查看文件：vehicle.jpg'}).click();
  await page.getByRole('dialog',{name:'查看文件'}).getByRole('button',{name:'開啟原檔',exact:true}).click();
  await page.locator('.nb-preview img').waitFor();
  const dimensions = await page.locator('.nb-preview img').evaluate(img=>[img.naturalWidth,img.naturalHeight]);
  check('shared prepareImage converts a 3200px photo into 1600px JPEG and preview reads bridge bytes',()=>assert.deepEqual(dimensions,[1600,900]));
  await screenshot('c5-image-preview');
  await page.getByRole('button',{name:'關閉',exact:true}).click();
  await page.getByRole('button',{name:'代提交申請',exact:true}).click();
  await page.getByRole('button',{name:'儲存階段'}).waitFor();
  const assistCount=await page.locator('.nb-assist').count(), selectedText=await page.locator('.nb-case.is-selected').innerText();
  check('submit without either driver declaration or inspection succeeds and opens the case',()=>{assert.equal(assistCount,0);assert(selectedText.includes('HM-NB-000900'));});

  await page.getByRole('button',{name:'代客建檔',exact:true}).click();
  await selectAssistUser(page, 'Sophie Wong', 'Sophie');
  await page.locator('.assist-existing button').filter({hasText:'HM-NB-000071'}).click();
  await page.getByLabel('回鄉證',{exact:true}).setInputFiles(pdf);
  await page.locator('.assist-file').getByText('proof.pdf').waitFor();
  await screenshot('c5-supplement');
  await page.getByRole('button',{name:'代提交補件'}).click();
  await page.getByRole('button',{name:'儲存階段'}).waitFor();
  const calls = await page.evaluate(()=>window.__assistCalls);
  check('supplement upload attaches requestId and submits S13',()=>{
    assert(calls.some(c=>c.path.endsWith('/cases/71/documents')&&c.body.requestId==='NB-DOC-001'));
    assert(calls.some(c=>c.path.endsWith('/cases/71/doc-requests/NB-DOC-001/submit')));
    assert(calls.some(c=>c.path.endsWith('/cases/900/update')&&c.body.vehicle.carId===51&&c.body.persons.length===2));
  });
  for (const lang of ['en','fr']) {
    await page.goto(`${origin}/scripts/tg5-c-preview.html?view=assist&lang=${lang}`);
    await page.locator('.nb-assist-launch').click();await page.locator('.nb-assist .assist-search').waitFor();
    const copy=await page.locator('.nb-assist').innerText();
    check(`${lang} assistance copy is translated`,()=>assert(!/[\u3400-\u9fff]/.test(copy)));
  }
  await page.setViewportSize({width:720,height:900});
  await page.goto(`${origin}/scripts/tg5-c-preview.html`);
  await page.locator('.support-conversation').filter({hasText:'Alex Chan'}).click();await page.locator('.customer-name-button').click();
  await drawer.getByText('HM-CS-000006',{exact:false}).waitFor();
  await screenshot('c4-customer-drawer-720');
  const bounds=await drawer.boundingBox();
  check('drawer fits 720px breakpoint without horizontal overflow',()=>assert(bounds.x>=0&&bounds.x+bounds.width<=721));
  check('browser has no runtime errors or external requests',()=>{assert.deepEqual(errors,[]);assert.deepEqual(external,[]);});
  console.log(`TG5_C_UI_CHECK=${checks}/${checks}`);
} finally { await browser.close(); }
