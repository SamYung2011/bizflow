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
  } finally {
    await browser?.close();
    await server.close();
  }
}
