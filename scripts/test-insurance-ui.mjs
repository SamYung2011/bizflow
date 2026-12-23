// Execute the two cross-record links against the actual workspace and fixture bridge.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { pathToFileURL } from 'node:url';

export async function exerciseInsurance(check) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
  const server = await createServer({
    configFile: false, envFile: false, esbuild: { jsx: 'automatic' }, server: { host: '127.0.0.1', port: 0 },
    define: { 'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://fixture.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('fixture') },
  });
  await server.listen();
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1060 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => console.error(e.message));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
      ? route.continue() : route.abort());
    await page.goto(server.resolvedUrls.local[0] + 'scripts/p8-insurance-preview.html?scenario=enquiry-list&lang=zh');
    await page.waitForFunction(() => window.__P8_PREVIEW_READY);
    const row = page.locator('.nb-case').filter({ hasText: 'HM-IQ-000003' }).first();
    await row.waitFor();
    const text = await row.innerText();
    check('application row shows mainland region and server stage', () => {
      assert.match(text, /港車北上/);
      assert.match(text, /保單核對中/);
    });
    await row.click();
    const detail = page.locator('.nb-detail');
    await detail.getByText('本申請的文件', { exact: true }).waitFor();
    const summary = await detail.innerText();
    check('linked policy, manufacture year and application files', () => {
      for (const word of ['製造年份', '2019', '本申請的保單', '本申請的文件', 'proposal.pdf', '打開保單核對'])
        assert(summary.includes(word), word);
    });
    async function capture(name) {
      if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + '/bizflow-' + name + '.png' });
    }
    check('mainland enquiry hides default cover and unanswered questions', () => {
      assert.doesNotMatch(summary, /想要的保障|無索償折扣|主要司機年齡|駕駛年資|事故／索償紀錄/);
    });
    await capture('enquiry');
    await detail.getByRole('button', { name: /proposal.pdf/ }).click();
    const download = page.getByRole('dialog').getByText('下載文件');
    await download.waitFor();
    const url = await download.getAttribute('href');
    await page.getByRole('dialog').getByRole('button', { name: '關閉' }).click();
    check('file opens via the staff file viewer', () => assert.match(url, /^blob:/));
    await detail.getByRole('button', { name: '打開保單核對' }).click();
    await detail.locator('h2').filter({ hasText: '#1' }).waitFor();
    const active = () => page.locator('.ins-type-tabs [aria-selected=true]').innerText();
    const tab = await active();
    const policy = await page.locator('.nb-case.is-selected').innerText();
    check('policy tab selects the linked policy', () => {
      assert.equal(tab, '保單核對');
      assert.match(policy, /#1\b/);
    });
    await capture('policy');
    await detail.getByRole('button', { name: /所屬申請 HM-IQ-000003/ }).click();
    await detail.locator('h2').filter({ hasText: 'HM-IQ-000003' }).waitFor();
    const nextTab = await active();
    const selected = await page.locator('.nb-case.is-selected').innerText();
    check('policy returns to its application', () => {
      assert.equal(nextTab, '投保及續保');
      assert.match(selected, /HM-IQ-000003/);
    });
    await page.goto(server.resolvedUrls.local[0] + 'scripts/p8-insurance-preview.html?scenario=policy-edit&lang=zh');
    await page.waitForFunction(() => window.__P8_PREVIEW_READY);
    const coverage = detail.getByLabel('保障類型');
    const source = detail.getByLabel('資料來源');
    const saved = [await coverage.inputValue(), await source.inputValue()];
    check('review form restores existing coverage and source', () => {
      assert.deepEqual(saved, ['第三者保險', '保單附表']);
    });
    await coverage.fill('  綜合汽車保險（全保）  ');
    await source.fill('  保單附表及條款 · 第 1–3 頁  ');
    const form = detail.locator('section').filter({ has: page.getByLabel('保障類型') });
    if (process.env.SHOTS_DIR) await form.screenshot({ path: process.env.SHOTS_DIR + '/bizflow-entry.png' });
    await detail.getByRole('button', { name: '標記已整理' }).click();
    const submission = await (await page.waitForFunction(() => window.__P8_EXTRACT)).jsonValue();
    check('edited values reach the real S3 request body', () => {
      assert.equal(submission.route, 'policies/1/extract');
      assert.equal(submission.body.coverType, '綜合汽車保險（全保）');
      assert.equal(submission.body.sourceNote, '保單附表及條款 · 第 1–3 頁');
      assert.equal(submission.body.status, 'ready');
    });
    for (const [label, status] of [['標記已整理', 'ready'], ['標記未能讀取', 'unreadable']]) {
      await page.reload();
      await page.waitForFunction(() => window.__P8_PREVIEW_READY);
      await coverage.fill('');
      await source.fill('');
      await detail.getByRole('button', { name: label }).click();
      const saved = await (await page.waitForFunction(() => window.__P8_EXTRACT)).jsonValue();
      check('empty coverage and source are null on ' + status, () => {
        assert.equal(saved.route, 'policies/1/extract');
        assert.equal(saved.body.status, status);
        assert.equal(saved.body.coverType, null);
        assert.equal(saved.body.sourceNote, null);
      });
    }
    async function answers(scenario, heading) {
      await page.goto(server.resolvedUrls.local[0] + 'scripts/p8-insurance-preview.html?scenario=' + scenario + '&lang=zh');
      await page.waitForFunction(() => window.__P8_PREVIEW_READY);
      const card = detail.locator('section').filter({ has: page.getByText(heading, { exact: true }) });
      await card.waitFor();
      await capture(scenario);
      return card.locator('.nb-info-line').evaluateAll(rows => Object.fromEntries(
        rows.map(row => [row.querySelector('span').textContent, row.querySelector('strong').textContent])));
    }
    const legacy = await answers('enquiry-legacy', '本次詢價');
    check('legacy HK enquiry preserves cover and supplied answers including zero', () => {
      assert.equal(legacy['想要的保障'], '綜合車保');
      assert.equal(legacy['無索償折扣（NCD）'], '0%');
      assert.equal(legacy['主要司機年齡'], '35');
      assert.equal(legacy['駕駛年資'], '0');
      assert.equal(legacy['事故／索償紀錄'], '過去三年一次');
      assert(!('製造年份' in legacy) && !('地區' in legacy));
    });
    const current = await answers('claim-no-injury-answer', '事故資料');
    check('claims without an injury answer omit the entire row', () => {
      assert(!('是否有人受傷？' in current));
    });
    const old = await answers('claim-detail', '事故資料');
    check('legacy claims keep the injury answer', () => assert.equal(old['是否有人受傷？'], '無人受傷'));
  } finally {
    await browser?.close();
    await server.close();
  }
}
