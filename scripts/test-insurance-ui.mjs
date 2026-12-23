// Exercise the actual insurance workspace against a fixture bridge.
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
    await exerciseRenewal(page, server.resolvedUrls.local[0], check);
  } finally {
    await browser?.close();
    await server.close();
  }
}

async function exerciseRenewal(page, origin, check) {
  const first = { enabled: true, theme: 'photo', url: 'https://example.invalid/pingan', promoCode: 'TESTCODE',
    'zh-Hant': { name: '中國平安保險（香港）', tag: '廣告', title: '香港車保專屬優惠', button: '前往平安投保',
      tip: '於平安網站輸入優惠碼 {code} 享優惠。' } };
  const second = { enabled: true, theme: 'dark', logo: 'gogox', url: 'https://example.invalid/gogox',
    'zh-Hant': { name: 'GoGoX Insurance', title: 'GoGoX 車保續保', steps: [['填寫資料', '輸入優惠碼']] },
    en: { steps: [['Enter details', '']] } };
  const pageUrl = 'https://example.invalid/insurance/api/v1/hk-renewal';
  let data = { partners: [first, second], revision: 7, updatedBy: 'mia@example.test', updatedAt: 1798000000000, pageUrl };
  let reads = 0;
  const posts = [];
  // The preview installs an in-page fetch fixture for S1–S11. Send only S12/S13 through page.route.
  await page.addInitScript(() => {
    const native = window.fetch.bind(window);
    let current = native;
    Object.defineProperty(window, 'fetch', { configurable: true, get: () => current, set(mock) {
      current = (input, options) => String(input).endsWith('/insurance/hk-renewal')
        ? native(input, options) : mock(input, options);
    } });
  });
  await page.route('**/functions/v1/honnmono-admin/insurance/hk-renewal', route => {
    const request = route.request();
    const reply = (status, json) => route.fulfill({ status, json });
    if (request.method() === 'GET') {
      if (++reads === 1) return reply(500, { error: 'Unavailable' });
    } else {
      assert.equal(request.method(), 'POST');
      const body = request.postDataJSON();
      posts.push(body);
      if (posts.length === 2) return reply(422, { detail: [
        { loc: ['body', 'partners', 1, 'url'], msg: 'must start with https://' },
        { loc: ['body', 'partners', 1, 'zh-Hant', 'name'], msg: 'Input should be a valid string' },
      ] });
      if (posts.length === 3) {
        data = { ...data, revision: 9, updatedBy: 'alex@example.test', partners: [first] };
        return reply(409, { detail: 'Renewal partners changed; reload before saving' });
      }
      if (posts.length === 4) return reply(500, { error: 'Unavailable' });
      data = { ...data, ...structuredClone(body), revision: 8, updatedBy: 'fixture@example.test' };
      data.partners[0] = { ...data.partners[0], promoCode: body.partners[0].promoCode.trim() };
    }
    return reply(200, { code: 0, result: data });
  });
  await page.goto(origin + 'scripts/p8-insurance-preview.html?scenario=policy-list&lang=zh');
  await page.waitForFunction(() => window.__P8_PREVIEW_READY);
  const drawer = page.getByRole('dialog', { name: '香港續保渠道' });
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const cards = drawer.locator('.renewal-card');
  const save = button(drawer, '儲存');
  const reload = button(drawer, '重新載入');
  const field = (scope, label) => scope.getByLabel(label, { exact: true });
  check('APP insurance does not fetch S12 on entry', () => assert.equal(reads, 0));
  await button(page, '香港續保渠道').click();
  await drawer.getByText('讀取失敗', { exact: true }).waitFor();
  await reload.waitFor();
  check('opening fetches once and shows the S12 failure with reload', () => assert.equal(reads, 1));
  await reload.click();
  await cards.nth(1).waitFor();
  const link = drawer.getByRole('link', { name: '打開網頁' });
  const preview = [await link.getAttribute('href'), await link.getAttribute('target')];
  const headings = await cards.locator('h3').allTextContents();
  check('S12 opens the public URL in a new tab and preserves partner order', () => {
    assert.deepEqual(preview, [pageUrl, '_blank']);
    assert.deepEqual(headings, [first['zh-Hant'].name, second['zh-Hant'].name]);
  });
  if (process.env.SHOTS_DIR) await page.screenshot({ path: process.env.SHOTS_DIR + '/renewal-drawer.png' });
  const secondCard = cards.nth(1);
  const steps = secondCard.locator('.renewal-steps');
  const stepFields = () => steps.locator('input').evaluateAll(inputs =>
    inputs.map(input => [input.value, input.getAttribute('placeholder')]));
  await button(secondCard, '簡').click();
  const missing = [await steps.locator('.renewal-step').count(), await steps.locator('[placeholder]').count()];
  check('Simplified without steps has no rows or step placeholders', () => assert.deepEqual(missing, [0, 0]));
  const placeholders = await Promise.all(['名稱', '標題'].map(label => field(secondCard, label).getAttribute('placeholder')));
  check('Simplified name and title retain Traditional placeholders', () =>
    assert.deepEqual(placeholders, [second['zh-Hant'].name, second['zh-Hant'].title]));
  await button(secondCard, '加一步').click();
  const rows = await steps.locator('.renewal-step').count();
  const blank = await stepFields();
  check('adding a Simplified step creates one blank row without placeholders', () => {
    assert.equal(rows, 1);
    assert.deepEqual(blank, [['', null], ['', null]]);
  });
  await field(steps, '標題').fill('填写资料');
  await button(secondCard, '英').click();
  const english = await stepFields();
  check('existing English steps have no placeholders even for a blank description', () =>
    assert.deepEqual(english, [['Enter details', null], ['', null]]));
  const name = field(secondCard, '名稱');
  const translated = [await name.inputValue(), await name.getAttribute('placeholder')];
  check('untranslated English name retains its Traditional placeholder', () =>
    assert.deepEqual(translated, ['', second['zh-Hant'].name]));
  await button(secondCard, '繁').click();
  await secondCard.getByRole('switch').uncheck();
  await button(secondCard, '上移').click();
  const top = cards.first();
  await field(top, '優惠碼').fill('  OFFER  ');
  await button(top, '加一步').click();
  const step = top.locator('.renewal-step').last();
  await field(step, '標題').fill('取得報價');
  await field(step, '說明').fill('確認方案');
  await save.click();
  await drawer.getByText('已儲存', { exact: true }).waitFor();
  await drawer.getByText(/最後修改：fixture@example.test · /).waitFor();
  const cleaned = await field(top, '優惠碼').inputValue();
  check('S13 sends the full reordered list with the original revision and restores the saved response', () => {
    assert.deepEqual(posts[0], { revision: 7, partners: [
      { ...second, enabled: false, promoCode: '  OFFER  ', 'zh-Hans': { steps: [['填写资料', '']] },
        'zh-Hant': { ...second['zh-Hant'], steps: [['填寫資料', '輸入優惠碼'], ['取得報價', '確認方案']] } }, first,
    ] });
    assert.equal(cleaned, 'OFFER');
  });
  await field(secondCard, '主按鈕連結').fill('http://example.invalid');
  await name.fill('');
  await save.click();
  await secondCard.getByText('url：must start with https://', { exact: true }).waitFor();
  const nameError = await secondCard.getByRole('alert')
    .getByText('zh-Hant.name：Input should be a valid string', { exact: true }).count();
  const misplaced = await top.getByRole('alert').count();
  check('raw 422 reason appears on the second card only', () => {
    assert.equal(posts[1].revision, 8);
    assert.equal(posts[1].partners[1].url, 'http://example.invalid');
    assert.equal(misplaced, 0);
  });
  check('blank Traditional name is reported as zh-Hant.name on the affected card', () => {
    assert.equal(posts[1].partners[1]['zh-Hant'].name, '');
    assert.equal(nameError, 1);
  });
  await name.fill(first['zh-Hant'].name);
  await field(secondCard, '主按鈕連結').fill(first.url);
  await save.click();
  await drawer.getByText('已有同事修改，請重新載入', { exact: true }).waitFor();
  await reload.click();
  await drawer.getByText(/最後修改：alex@example.test/).waitFor();
  const count = await cards.count();
  check('409 reload replaces the stale draft with the other editor’s version', () => {
    assert.equal(count, 1);
    assert.equal(reads, 3);
  });
  await button(drawer, '新增合作方').click();
  const added = cards.nth(1);
  await added.getByText('新合作方').waitFor();
  assert.equal(await added.getByRole('switch').isChecked(), false);
  await added.locator('summary').click();
  for (const [tab, expected] of [
    ['繁', ['優惠碼', '已複製優惠碼', '了解續保流程', '持牌保險經紀公司 · 牌照編號', '服務條款', '私隱政策']],
    ['簡', ['优惠码', '已复制优惠码', '了解续保流程', '持牌保险经纪公司 · 牌照编号', '服务条款', '隐私政策']],
    ['英', ['Promo code', 'Promo code copied', 'How to renew', 'Licensed insurance broker · Licence no.', 'Terms of service', 'Privacy policy']],
  ]) {
    await button(added, tab).click();
    const values = await Promise.all(['優惠碼標籤', '複製成功提示', '流程按鈕文字', '牌照標籤', '條款文字', '私隱文字']
      .map(label => field(added, label).inputValue()));
    check('new partner has all six public defaults in ' + tab, () => assert.deepEqual(values, expected));
  }
  await save.click();
  await drawer.getByText('儲存失敗，請重試', { exact: true }).waitFor();
  check('blank name reaches S13 and server failure keeps the edit available', () => {
    assert.equal(posts[3].revision, 9);
    assert.equal(posts[3].partners[1].theme, 'light');
    assert.equal(posts[3].partners[1]['zh-Hant'].name, undefined);
    assert(!('logo' in posts[3].partners[1]));
  });
  await button(added.locator('.renewal-heading'), '刪除').click();
  assert.equal(await cards.count(), 1);
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await button(page, '香港續保渠道').click();
  await cards.first().waitFor();
  await button(drawer, '關閉').click();
  check('delete, Escape and reopen start a fresh S12 session', () => assert.equal(reads, 4));
  for (const [lang, title, labels] of [
    ['en', 'Hong Kong renewal partners', ['Traditional Chinese', 'Simplified Chinese', 'English']],
    ['fr', 'Partenaires de renouvellement à Hong Kong', ['Chinois traditionnel', 'Chinois simplifié', 'Anglais']],
  ]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + 'scripts/p8-insurance-preview.html?scenario=policy-list&embed=1&lang=' + lang);
    await button(page, title).click();
    const panel = page.getByRole('dialog', { name: title });
    await panel.locator('.renewal-card').waitFor();
    const languages = await panel.locator('.renewal-languages button').allTextContents();
    const fits = await panel.locator('.customer-content').evaluate(el => el.scrollWidth <= el.clientWidth);
    check('narrow ' + lang + ' drawer shows localized tabs without horizontal scrolling', () => {
      assert.deepEqual(languages, labels);
      assert(fits);
    });
  }
}
