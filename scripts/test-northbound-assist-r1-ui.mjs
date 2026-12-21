import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { selectAssistUser } from './northbound-assist-ui.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:5199';
const output = process.env.EVIDENCE_DIR || '/tmp/support-profile-r1-1019';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [], external = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
  external.push(url.origin); return route.abort();
});
await page.addInitScript(() => localStorage.setItem('bizflow-lang', new URLSearchParams(location.search).get('lang') || 'zh'));
async function load(lang = 'zh') {
  await page.goto(`${origin}/scripts/tg5-c-preview.html?view=assist&lang=${lang}`);
  await page.locator('.nb-assist-launch').click();
  // Model real backend responses: partially filled 0+2 draft, validated count, active-case conflict.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (url, init = {}) => {
      if (init.method === 'POST' && String(url).endsWith('/assist/users/801/cases')) {
        return Response.json({ code: 409, des: 'Northbound case in progress', result: { id: 71, caseNo: 'HM-NB-000071' } }, { status: 409 });
      }
      if (String(url).endsWith('/update')) {
        const body = JSON.parse(init.body);
        if (body.persons.length !== (body.driverMode === '0+2' ? 2 : 1)) return Response.json({ code: 422 }, { status: 422 });
      }
      const response = await fetch(url, init);
      if (init.method === 'POST' && String(url).endsWith('/assist/users/800/cases')) {
        const value = await response.json(); value.result.driverMode = '0+2'; value.result.persons = [];
        return Response.json(value);
      }
      return response;
    };
  });
}
const plate = page.getByLabel('車牌', { exact: true });
const car = page.getByLabel('使用者名下車輛', { exact: true });
const save = page.getByRole('button', { name: '儲存並上傳文件', exact: true });
const updates = () => page.evaluate(() => window.__assistCalls.filter(call => call.path.endsWith('/update')));
try {
  await load(); await selectAssistUser(page, 'Alex Chan');
  await page.getByRole('button', { name: '建立草稿' }).click();
  const drivers = () => page.locator('.assist-grid label').filter({ hasText: /^指定司機 \d/ }).locator('input');
  await page.getByLabel('指定司機 2', { exact: true }).waitFor();
  await car.selectOption('');
  assert.equal(await plate.inputValue(), '');
  await car.selectOption('51');
  assert.equal(await plate.inputValue(), 'AB 1234');
  assert.equal(await drivers().count(), 2);
  await page.getByLabel('指定司機 1', { exact: true }).fill('Alex Chan');
  await page.getByLabel('指定司機 2', { exact: true }).fill('Chris Chan');
  await page.getByLabel('司機模式', { exact: true }).selectOption('1+1');
  assert.equal(await drivers().count(), 1);
  assert.equal(await page.getByLabel('指定司機 1', { exact: true }).inputValue(), 'Alex Chan');
  await page.getByLabel('司機模式', { exact: true }).selectOption('0+2');
  assert.equal(await drivers().count(), 2);
  await page.getByLabel('指定司機 2', { exact: true }).fill('Chris Chan');
  await page.screenshot({ path: `${output}/fs1-two-drivers.png` });
  await save.click();
  await page.getByRole('button', { name: '預覽申請', exact: true }).waitFor();
  const [update] = await updates();
  assert.equal(update.body.vehicle.carId, 51);
  assert.equal(update.body.vehicle.plateNo, 'AB 1234');
  assert.equal(update.body.driverMode, '0+2');
  assert.deepEqual(update.body.persons.map(person => person.name), ['Alex Chan', 'Chris Chan']);
  console.log('ASSIST_R1_UI 1: initial 0+2 and mode changes render and submit the exact driver count');
  const pdf = name => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 local fixture') });
  const bad = { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid image') };
  await page.getByLabel('車輛牌簿正面', { exact: true }).setInputFiles([pdf('first.pdf'), bad, pdf('third.pdf')]);
  await page.locator('.assist-file').getByText('third.pdf', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.assist-upload-kind input').disabled);
  assert.deepEqual(await page.locator('.assist-file .nb-doc-open strong').allTextContents(), ['first.pdf', 'third.pdf']);
  assert.match(await page.locator('.assist-file-failure').innerText(), /上傳失敗：broken.png/);
  assert.equal(await page.locator('.assist-file-failure').count(), 1);
  const attaches = (await page.evaluate(() => window.__assistCalls)).filter(call => call.path.endsWith('/documents'));
  assert.equal(attaches.length, 2); assert.equal(new Set(attaches.map(call => call.body.cfid)).size, 2);
  await page.screenshot({ path: `${output}/fm1-upload-partial-failure.png` });
  console.log('ASSIST_R1_UI 2: successful attachments stay visible, failed filename is isolated, later files continue');
  for (const lang of ['zh', 'en', 'fr']) {
    await load(lang); await selectAssistUser(page, 'Sophie Wong');
    await page.locator('.nb-card .nb-primary').click();
    await page.getByRole('alert').getByText(/HM-NB-000071/).waitFor();
    const message = await page.getByRole('alert').innerText();
    assert(message.includes('HM-NB-000071'));
    if (lang === 'zh') assert(message.includes('此使用者已有在辦申請（案號 HM-NB-000071）'));
    else assert(!/[\u3400-\u9fff]/.test(message));
    assert.equal(await page.getByRole('alert').getByRole('button').count(), 1);
    if (lang === 'zh') await page.screenshot({ path: `${output}/fs2-existing-case-409.png` });
    await page.getByRole('alert').getByRole('button').click();
    await page.locator('.assist-context').getByText('HM-NB-000071', { exact: true }).waitFor();
    assert((await page.locator('.assist-context').innerText()).includes('Sophie Wong'));
    assert((await page.evaluate(() => window.__assistCalls)).some(call => call.path.endsWith('/assist/cases/71') && call.method === 'GET'));
    console.log(`ASSIST_R1_UI ${lang === 'zh' ? 3 : lang === 'en' ? 4 : 5}: ${lang} conflict identifies and opens the existing customer case`);
  }
  await load(); await selectAssistUser(page, 'Registered User');
  await page.getByRole('button', { name: '建立草稿' }).click();
  await page.getByText('此使用者尚未新增車輛', { exact: true }).waitFor();
  assert.equal(await car.inputValue(), '');
  assert.equal(await plate.inputValue(), '');
  await page.getByLabel('指定司機 1', { exact: true }).fill('Chris Chan');
  await save.click();
  assert(await plate.evaluate(input => input.validity.valueMissing && input === document.activeElement));
  assert.deepEqual(await updates(), []);
  console.log('ASSIST_R1_UI 6: empty plate blocks saving before any update request');

  await plate.fill('CD 5678');
  await save.click();
  await page.getByRole('heading', { name: '上傳與預覽', exact: true }).waitFor();
  await page.getByLabel('車輛牌簿正面', { exact: true }).waitFor();
  const saved = await updates();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].body.vehicle.carId, null);
  assert.equal(saved[0].body.vehicle.plateNo, 'CD 5678');
  assert.deepEqual(saved[0].body.persons.map(person => person.name), ['Chris Chan']);
  console.log('ASSIST_R1_UI 7: a typed plate and driver reach file upload without a registered car');
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  console.log('ASSIST_R1_UI_CHECK=7/7');
} finally { await browser.close(); }
