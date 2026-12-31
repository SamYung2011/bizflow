// Local-only preview shared with the customer-note tests.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const origin = process.env.PREVIEW_ORIGIN || 'http://127.0.0.1:5199';
assert(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, serviceWorkers: 'block' });
page.setDefaultTimeout(7500);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
const drawer = page.getByRole('dialog', { name: '客戶檔案' });
const start = drawer.getByRole('button', { name: '傳送訊息' });
const reply = page.locator('.support-composer textarea');
const chat = page.locator('.customer-name-button');
const thread = page.locator('.support-thread');
const profile = async name => {
  await page.locator('.assist-search input').fill(name);
  await page.locator('.assist-search input').press('Enter');
  await page.locator('.assist-users button').filter({ hasText: name }).click();
  await drawer.getByRole('textbox', { name: '客戶備註' }).waitFor();
};
const compose = async name => {
  await profile(name);
  await start.click();
  await chat.filter({ hasText: name }).waitFor();
  await reply.waitFor();
};
const shots = async name => {
  if (process.env.EVIDENCE_DIR) await page.screenshot({ path: process.env.EVIDENCE_DIR + '/' + name + '.png' });
};
try {
  await page.goto(origin + '/task-platform/scripts/customer-notes-preview.html');
  await profile('Registered User');
  await shots('start-profile');
  await start.click();
  await reply.fill('草稿甲');
  await compose('Ryan Ho');
  assert.equal(await reply.inputValue(), '');
  assert.equal(await page.locator('.support-closed').count(), 0);
  await reply.fill('草稿乙');
  await profile('Registered User');
  assert.equal(await drawer.locator('.customer-history').count(), 0);
  await start.click();
  assert.equal(await reply.inputValue(), '草稿甲');
  console.log('PASS an unsent message creates no thread, closed chats stay closed and drafts are private to each user');

  await page.evaluate(() => window.fixtureConfigureMock({ failNext: true, sendDelay: 300 }));
  await reply.press('Enter');
  const retry = page.getByRole('button', { name: '未送出' });
  await retry.waitFor();
  await compose('Ryan Ho');
  assert.equal(await reply.inputValue(), '草稿乙');
  assert.equal(await retry.count(), 0);
  await compose('Registered User');
  await retry.evaluate(button => { button.click(); button.click(); });
  await reply.fill('下一條');
  await page.locator('.support-case-id').waitFor();
  await thread.getByText('草稿甲', { exact: true }).waitFor();
  assert.equal(await reply.inputValue(), '下一條');
  assert.equal(await thread.locator('.is-staff').count(), 1);
  await page.locator('.support-conversation.is-selected').getByText('客服發起', { exact: false }).waitFor();
  console.log('PASS first-send retry stays with the recipient, double-click sends once and preserves the next draft');

  const number = await page.locator('.support-case-id').textContent();
  await compose('Alex Chan');
  assert.equal(await page.locator('.support-case-id').textContent(), 'HM-CS-000001');
  assert.equal(await reply.inputValue(), '');
  await compose('Registered User');
  assert.equal(await page.locator('.support-case-id').textContent(), number);
  assert.equal(await reply.inputValue(), '下一條');
  await shots('start-sent');
  console.log('PASS existing sessions reopen with their history and drafts');

  await compose('Ryan Ho');
  await page.evaluate(() => window.fixtureConfigureMock({ sendDelay: 700 }));
  await reply.press('Enter');
  await compose('Registered User');
  await page.waitForTimeout(850);
  assert.equal(await chat.innerText(), 'Registered User');
  assert.equal(await thread.getByText('草稿乙').count(), 0);
  await compose('Ryan Ho');
  await thread.getByText('草稿乙', { exact: true }).waitFor();
  assert.notEqual(await page.locator('.support-case-id').textContent(), 'HM-CS-000005');
  console.log('PASS sending to a former customer creates a separate conversation without switching the current chat back');

  for (const view of ['northbound', 'insurance']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await profile('Registered User');
    assert.equal(await start.count(), 0);
    await page.keyboard.press('Escape');
  }
  console.log('PASS shared northbound and insurance profiles have no new action');
  await page.getByRole('button', { name: 'support', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await profile('Registered User');
  assert(await start.isVisible());
  assert(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth));
  await shots('start-mobile');
  await start.click();
  await reply.waitFor();
  await page.getByRole('button', { name: '返回會話列表' }).click();
  await page.locator('.assist-search input').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS a narrow screen can start a message and return to search');
} finally {
  await browser.close();
}
