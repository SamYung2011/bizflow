import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { selectAssistUser } from './northbound-assist-ui.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:5199';
const output = process.env.EVIDENCE_DIR;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
  errors.push(url.origin); return route.abort();
});
await page.addInitScript(() => localStorage.setItem('bizflow-lang', new URLSearchParams(location.search).get('lang') || 'zh'));
const assist = page.locator('.nb-assist');
const groups = assist.locator('.assist-upload-group');
const button = name => assist.getByRole('button', { name, exact: true });
const input = name => assist.getByLabel(name, { exact: true });
const calls = suffix => page.evaluate(end => window.__assistCalls.filter(call => call.method === 'POST' && call.path.endsWith(end)).map(c => c.body), suffix);
let checks = 0;
const pass = title => console.log(`ASSIST_V2_UI ${++checks}: ${title}`);
async function open(user = 'Alex Chan', query = '') {
  await page.goto(`${origin}/scripts/tg5-c-preview.html?view=assist${query}`);
  await page.locator('.nb-assist-launch').click();
  await selectAssistUser(page, user);
  await assist.locator('.nb-card .nb-primary').waitFor();
}
async function save() {
  await button('儲存並上傳文件').click();
  await groups.first().waitFor();
}
const card = (group, title) => group.locator('.assist-upload-kind').filter({ has: page.getByLabel(title, { exact: true }) });
async function upload(group, title, name) {
  const target = card(group, title);
  await target.locator('input').setInputFiles({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 fixture') });
  await target.getByText(name, { exact: true }).waitFor();
  await target.locator('input:enabled').waitFor();
}
const contacts = [
  ['Mia Lee', '60001234', 'Test Road 1'],
  ['Jay Wong', '60008765', 'Test Road 2'],
];
try {
  await open();
  await button('建立草稿').click();
  await input('香港身份證號碼').fill('ID-TEST');
  await input('回鄉證號碼').fill('HRP-TEST');
  await input('司機模式').selectOption('0+2');
  for (const [i, [name, phone, address]] of contacts.entries()) {
    await input(`指定司機 ${i + 1}`).fill(name);
    const driver = assist.locator('.assist-driver').nth(i);
    await driver.getByLabel('司機香港電話').fill(phone);
    await driver.getByLabel('司機香港住址').fill(address);
  }
  await save();
  assert.deepEqual(await calls('/users/800/cases'), [{ kind: 'first', formVersion: 2 }]);
  const [first] = await calls('/update');
  assert.equal(first.formVersion, 2);
  assert.equal(first.applicant.idNo, 'ID-TEST');
  assert.equal(first.applicant.hrpNo, 'HRP-TEST');
  assert.deepEqual(first.persons, contacts.map(([name, phoneHk, addressHk]) => ({ role:'driver', name, phoneHk, addressHk })));
  pass('create and update send v2, owner numbers and both drivers’ individual contacts');

  const owner = groups.nth(0), firstDriver = groups.nth(1), secondDriver = groups.nth(2);
  assert.deepEqual(await groups.locator('h4').allTextContents(), ['車主 · Alex Chan', '指定司機 1 · Mia Lee', '指定司機 2 · Jay Wong']);
  const common = ['香港身份證 · 正面','香港身份證 · 反面','回鄉證 · 正面','回鄉證 · 反面','中國駕駛執照 · 正頁','中國駕駛執照 · 副頁（含內頁）'];
  for (const [i, group] of [owner, firstDriver, secondDriver].entries()) {
    const wanted = common.concat(i === 0 ? ['車輛牌簿正面','香港驗車紙'] : ['司機聲明書']);
    assert.deepEqual((await group.locator('label strong').allTextContents()).sort(), wanted.sort());
  }
  assert.match(await card(owner, '香港驗車紙').innerText(), /選填（車齡滿 6 年或以上適用）/);
  for (const group of [firstDriver, secondDriver]) assert.match(await card(group, '司機聲明書').innerText(), /選填/);
  assert.equal(await assist.getByText('待上傳', { exact:true }).count(), 19);
  if (output) await page.screenshot({ path: `${output}/v2-owner.png` });
  pass('separate owner and two driver groups, 19 required pages plus 3 optional uploads');

  await upload(owner, '香港身份證 · 反面', 'owner.pdf');
  await upload(firstDriver, '香港身份證 · 反面', 'first.pdf');
  await upload(secondDriver, '香港身份證 · 正面', 'second.pdf');
  await upload(secondDriver, '中國駕駛執照 · 副頁（含內頁）', 'inside.pdf');
  await upload(firstDriver, '司機聲明書', 'declaration.pdf');
  const bodies = await calls('/documents');
  assert.deepEqual(bodies.map(({ kind, personId, side }) => [kind,personId,side]), [
    ['id_card',null,'back'], ['id_card',83,'back'], ['id_card',95,'front'],
    ['cn_driving_license',95,'supplement'], ['driver_declaration',83,''],
  ]);
  assert(bodies.every(body => !('requestId' in body) && !('required' in body)));
  assert.equal(await assist.locator('.assist-file').count(), 5);
  assert.equal(await card(secondDriver, '香港身份證 · 反面').locator('.assist-file').count(), 0);
  assert.deepEqual(await firstDriver.locator('.assist-file strong').allTextContents(), ['first.pdf','declaration.pdf']);
  if (output) {
    await firstDriver.evaluate(group => group.scrollIntoView({block:'start'}));
    await page.screenshot({ path: `${output}/v2-driver.png` });
  }
  pass('uploads use the returned driver IDs, correct page and null owner ID without cross-listing files');

  await button('返回搜尋').click();
  await assist.locator('.assist-existing button').filter({hasText:'HM-NB-000900'}).click();
  assert.equal(await input('香港身份證號碼').inputValue(), 'ID-TEST');
  assert.equal(await input('回鄉證號碼').inputValue(), 'HRP-TEST');
  for (const [i, values] of contacts.entries()) {
    assert.deepEqual(await assist.locator('.assist-driver').nth(i).locator('input').evaluateAll(nodes => nodes.map(n => n.value)), values);
  }
  await input('司機模式').selectOption('1');
  assert.equal(await assist.locator('.assist-driver').count(), 0);
  await input('司機模式').selectOption('0+2');
  await save();
  assert.deepEqual((await calls('/update'))[1].persons.map(p=>p.id), [83,95]);
  assert.equal(await assist.locator('.assist-file').count(), 5);
  pass('reopening a draft preserves contacts and stable IDs, including after temporary mode changes');

  await card(firstDriver, '香港身份證 · 反面').getByRole('button',{name:'移除文件：first.pdf'}).click();
  await firstDriver.getByText('first.pdf',{exact:true}).waitFor({state:'detached'});
  assert.equal(await assist.locator('.assist-file').count(), 4);
  await button('預覽申請').click();
  await button('代提交申請').click();
  const alert = assist.getByRole('alert');
  await alert.getByText('請補齊以下項目').waitFor();
  const missing = await alert.innerText();
  assert(missing.includes('指定司機 1 · Mia Lee · 香港身份證 · 反面'));
  assert(!missing.includes('車主 · Alex Chan · 香港身份證 · 反面'));
  assert(!missing.includes('指定司機 2 · Jay Wong · 香港身份證 · 正面'));
  assert(!missing.includes('香港驗車紙'));
  assert(!missing.includes('司機聲明書'));
  pass('removal and missing-page messages distinguish the driver, page and owner');

  await open('Registered User','&files=1');
  await page.evaluate(() => window.fetch('https://fixture.invalid/functions/v1/honnmono-admin/northbound/assist/users/99001/cases',
    { method:'POST',body:JSON.stringify({kind:'first'}) }).then(response => response.json()));
  await button('建立草稿').click();
  await input('車牌').fill('AB 9090');
  await input('司機模式').selectOption('1');
  await save();
  const [upgrade] = await calls('/update');
  assert.equal(upgrade.formVersion,2);
  assert.deepEqual(upgrade.persons,[]);
  assert.equal(await assist.locator('input[type=file]').count(),8);
  assert.equal(await owner.locator('.assist-file').count(),1);
  assert.equal(await groups.filter({hasText:'未分格的舊文件'}).locator('.assist-file').count(),2);
  assert.equal(await card(owner,'回鄉證 · 正面').locator('.assist-file').count(),0);
  assert.equal(await card(owner,'回鄉證 · 反面').locator('.assist-file').count(),0);
  pass('saving a v1 draft upgrades it to owner-only v2 and keeps unassigned files out of required slots');

  await open('Sophie Wong','&v2Request=1');
  await assist.locator('.assist-existing button').click();
  await groups.first().waitFor();
  const driverGroup = groups.filter({hasText:'指定司機 1'});
  assert.equal(await driverGroup.locator('input').count(),7);
  assert.match(await card(driverGroup, '司機聲明書').innerText(), /選填/);
  assert.equal(await input('其他文件').count(),1);
  await upload(driverGroup,'回鄉證 · 正面','request-a.pdf');
  await input('待補件').selectOption('NB-DOC-002');
  assert.equal(await assist.locator('input[type=file]').count(),4);
  assert.equal(await assist.locator('.assist-file').count(),0);
  await upload(driverGroup,'回鄉證 · 正面','request-b.pdf');
  assert.deepEqual((await calls('/documents')).map(b=>[b.requestId,b.kind,b.personId,b.side]),
    [['NB-DOC-001','hrp',37,'front'],['NB-DOC-002','hrp',37,'front']]);
  pass('v2 requests expand driver files, retain other files and isolate the same page across requests');

  await input('待補件').selectOption('NB-DOC-003');
  assert.equal(await assist.getByText('待上傳', {exact:true}).count(),2);
  await upload(groups.filter({hasText:'車主'}), '香港驗車紙', 'inspection.pdf');
  await upload(driverGroup, '司機聲明書', 'declaration.pdf');
  assert.deepEqual((await calls('/documents')).slice(-2).map(b=>[b.requestId,b.kind,b.personId,b.side]),
    [['NB-DOC-003','inspection_cert',null,''],['NB-DOC-003','driver_declaration',37,'']]);
  pass('explicitly requested optional documents can be supplied for the correct owner and driver');

  await open();
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (!String(url).endsWith('/update')) return res;
      const data = await res.json();
      data.result.documentRequirements = [{ kind:'hrp',personId:83,side:'back',required:true }];
      return Response.json(data);
    };
  });
  await input('申請類型').selectOption('renewal');
  await button('建立草稿').click();
  await input('指定司機 1').fill('Test Driver');
  await save();
  assert.equal(await assist.locator('input[type=file]').count(),1);
  assert.equal(await input('回鄉證 · 反面').count(),1);
  assert.deepEqual(await calls('/users/800/cases'),[{kind:'renewal',formVersion:2}]);
  pass('renewal uses v2 and only the returned requirements are rendered');

  for (const lang of ['en','fr']) {
    await page.setViewportSize({width:720,height:900});
    await open('Alex Chan', '&lang='+lang);
    await assist.locator('.nb-card select').selectOption('reapply');
    await assist.locator('.nb-card .nb-primary').click();
    await assist.locator('.assist-driver input').first().fill('Test Driver');
    assert(!/[\u3400-\u9fff]/.test(await assist.locator('.assist-fields').innerText()));
    await assist.locator('.assist-fields button[type=submit]').click();
    await groups.first().waitFor();
    assert.equal(await groups.count(),2);
    assert(!/[\u3400-\u9fff]/.test(await assist.innerText()));
    assert(await assist.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    assert.deepEqual(await calls('/users/800/cases'),[{kind:'reapply',formVersion:2}]);
    pass(lang+' reapplication form and upload fit a narrow screen with translated labels');
  }
  assert.deepEqual(errors, []);
  console.log(`ASSIST_V2_UI_CHECK=${checks}/${checks}`);
} finally { await browser.close(); }
