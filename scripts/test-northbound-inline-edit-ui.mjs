import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:5199';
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
const detail = page.locator('.nb-detail');
const line = label => detail.locator('.nb-info-line').filter({ has: page.locator(`span:text-is("${label}")`) });
const value = label => line(label).locator('strong');
const edits = () => page.evaluate(() => window.__assistCalls.filter(call => call.method === 'POST' && call.path.endsWith('/edit')).map(call => call.body));
const lastAction = () => detail.locator('.nb-detail-head small').innerText();
let checks = 0;
const pass = title => console.log(`NB_INLINE_EDIT ${++checks}: ${title}`);
async function open(query = '') {
  await page.goto(`${origin}/scripts/tg5-c-preview.html?view=assist${query}`);
  await page.locator('.nb-case').first().click();
  await detail.waitFor();
}

try {
  await open();
  await page.evaluate(() => { window.__noReload = true; });
  const before = await lastAction();
  assert.equal(await value('姓名').getAttribute('title'), '雙擊修改');
  await value('姓名').dblclick();
  const name = line('姓名').getByLabel('姓名', { exact: true });
  assert.equal(await name.inputValue(), 'Sophie Wong');
  assert.equal(await name.getAttribute('maxlength'), '255');
  await name.fill('Sophie Chan');
  await name.press('Enter');
  await line('姓名').locator('fieldset:disabled').waitFor();
  await value('姓名').waitFor();
  assert.equal(await value('姓名').innerText(), 'Sophie Chan');
  assert.deepEqual(await edits(), [{ applicant: { name: 'Sophie Chan' } }]);
  assert.equal(await lastAction(), before);
  assert.equal(await page.evaluate(() => window.__noReload), true);
  pass('Enter sends only the changed field, locks while saving, shows the returned value without reload; last action unchanged');

  await value('香港電話').dblclick();
  await line('香港電話').locator('input').fill('99999999');
  await line('香港電話').locator('input').press('Escape');
  assert.equal(await value('香港電話').innerText(), '66001002');
  await value('內地電話').dblclick();
  await page.locator('.nb-detail h3').first().click();
  assert.equal(await value('內地電話').innerText(), '13800138000');
  assert.equal((await edits()).length, 1);
  pass('Esc restores the value and an unchanged blur sends nothing');

  await value('車輛顏色').dblclick();
  await line('車輛顏色').locator('input').fill('Blue');
  await page.locator('.nb-detail h3').first().click();
  await line('車輛顏色').locator('strong:text-is("Blue")').waitFor();
  assert.deepEqual((await edits()).at(-1), { vehicle: { color: 'Blue' } });
  pass('blur with a change saves');

  await value('車牌').dblclick();
  await line('車牌').locator('input').fill('  ');
  await line('車牌').locator('input').press('Enter');
  assert.equal(await line('車牌').locator('input').count(), 1);
  await line('車牌').locator('input').press('Escape');
  assert.equal(await value('車牌').innerText(), 'AB 1234');
  assert.equal((await edits()).length, 2);
  pass('blank plate follows the assist form rule and is not sent');

  await value('品牌與車款').dblclick();
  const model = line('品牌與車款').getByLabel('車款', { exact: true });
  assert.equal(await line('品牌與車款').getByLabel('車輛品牌', { exact: true }).inputValue(), 'BYD');
  assert.equal(await model.inputValue(), 'Seal');
  await model.fill('Seal U');
  await model.press('Enter');
  await line('品牌與車款').locator('strong:text-is("BYD Seal U")').waitFor();
  assert.deepEqual((await edits()).at(-1), { vehicle: { model: 'Seal U' } });
  pass('brand and model are two text boxes; only the changed one is sent');

  const gets = () => page.evaluate(() => window.__assistCalls.filter(call => call.method === 'GET' && call.path === '/northbound/cases/71').length);
  await value('香港聯絡地址').dblclick();
  await line('香港聯絡地址').locator('input').fill('Kowloon typing');
  const seen = await gets();
  await page.waitForFunction(count => window.__assistCalls.filter(call => call.method === 'GET' && call.path === '/northbound/cases/71').length > count, seen, { timeout: 15000 });
  assert.equal(await line('香港聯絡地址').locator('input').inputValue(), 'Kowloon typing');
  await line('香港聯絡地址').locator('input').press('Escape');
  pass('the 10-second detail refetch does not overwrite a value being edited');

  await value('指定司機配置').dblclick();
  const mode = line('指定司機配置').getByLabel('司機模式', { exact: true });
  assert.deepEqual(await mode.locator('option').allTextContents(),
    ['1 · 只限車主駕駛', '1+1 · 車主及一名指定司機', '0+2 · 兩名指定司機，車主不駕駛']);
  assert.equal(await mode.inputValue(), '1+1');
  await line('指定司機配置').getByLabel('指定司機 1', { exact: true }).fill('Mia Lee');
  await line('指定司機配置').getByLabel('司機香港電話', { exact: true }).fill('60001234');
  await line('指定司機配置').getByLabel('司機香港住址', { exact: true }).press('Enter');
  await detail.locator('.nb-info-line span:text-is("指定司機 1")').waitFor();
  assert.deepEqual((await edits()).at(-1), { driverMode: '1+1', persons: [{ role: 'driver', name: 'Mia Lee', phoneHk: '60001234', addressHk: '' }] });
  assert.equal(await line('指定司機 1').locator('strong').innerText(), 'Mia Lee');
  pass('driver arrangement uses the assist driver fields and sends mode with drivers');

  await open('&editFail=1&lang=en');
  await value('Name').dblclick();
  await line('Name').locator('input').fill('Wrong');
  await line('Name').locator('input').press('Enter');
  assert.equal(await line('Name').getByRole('alert').innerText(), 'Action failed. Please retry.');
  assert.equal(await value('Name').innerText(), 'Sophie Wong');
  assert.equal(await value('Name').getAttribute('title'), 'Double-click to edit');
  assert.deepEqual(await edits(), [{ applicant: { name: 'Wrong' } }]);
  pass('failure shows the message in place and restores the original value (English)');

  await open('&editFail=1&lang=fr');
  assert.equal(await value('Nom').getAttribute('title'), 'Double-cliquez pour modifier');
  await value('Nom').dblclick();
  await line('Nom').locator('input').fill('Faux');
  await line('Nom').locator('input').press('Enter');
  assert.equal(await line('Nom').getByRole('alert').innerText(), 'Échec de l’action. Réessayez.');
  pass('French copy');

  assert.deepEqual(errors, []);
  console.log(`NB_INLINE_EDIT_SELF_CHECK=${checks}/${checks}`);
} finally {
  await browser.close();
}
