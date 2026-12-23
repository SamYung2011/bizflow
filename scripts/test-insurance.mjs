import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { build, transform } from 'esbuild';

let checks = 0;
function check(name, fn) { fn(); console.log(`insurance ${++checks}: ${name}`); }

const bundle = await build({ entryPoints: ['src/lib/insuranceApi.js'], bundle: true,
  platform: 'node', format: 'esm', write: false,
  define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: 'https://fixture.invalid', VITE_SUPABASE_ANON_KEY: 'public-fixture' }) } });
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const originalFetch = globalThis.fetch;
const calls = [];
globalThis.fetch = async (url, options) => {
  calls.push({ url: String(url), options });
  return url.includes('/files/') ? new Response(new Uint8Array([0, 255, 38]),
    { headers: { 'content-type': 'application/octet-stream' } }) : Response.json({ code: 0, result: { ok: true } });
};
const auth = { accessToken: 'fixture-token' };
try {
  await api.listItems({ type: 'policy', status: 'uploaded', q: 'HM-1', page: 2, size: 30 }, auth);
  await api.getPolicy(7, auth);
  await api.extractPolicy(7, { status: 'ready', insurer: 'Local', coverType: 'Comprehensive', sourceNote: 'Schedule' }, auth);
  await api.getClaim(8, auth);
  await api.changeClaimStage(8, { status: 'received' }, auth);
  await api.requestClaimDocuments(8, { kinds: ['police_doc'], note: 'Resend' }, auth);
  await api.reviewClaimDocument(8, 9, { status: 'accepted' }, auth);
  await api.addClaimNotice(8, { text: 'Received' }, auth);
  await api.getEnquiry(10, auth);
  await api.changeEnquiryStage(10, { status: 'quoted', quote: { insurer: 'Local', premium: '1000', cover: 'Third party', validUntil: '2026-12-31' } }, auth);
  check('S1-S10 stay on the authenticated bridge with expected methods', () => {
    assert.deepEqual(calls.map(x => [new URL(x.url).pathname.replace('/functions/v1/honnmono-admin', ''), x.options.method]), [
      ['/insurance/items', 'GET'], ['/insurance/policies/7', 'GET'], ['/insurance/policies/7/extract', 'POST'],
      ['/insurance/claims/8', 'GET'], ['/insurance/claims/8/stage', 'POST'],
      ['/insurance/claims/8/doc-requests', 'POST'], ['/insurance/claims/8/documents/9/review', 'POST'],
      ['/insurance/claims/8/notice', 'POST'], ['/insurance/enquiries/10', 'GET'],
      ['/insurance/enquiries/10/stage', 'POST'],
    ]);
    assert.equal(new URL(calls[0].url).searchParams.get('q'), 'HM-1');
    assert.deepEqual(JSON.parse(calls[9].options.body).quote, { insurer: 'Local', premium: '1000', cover: 'Third party', validUntil: '2026-12-31' });
    assert(calls.every(x => x.options.headers.Authorization === 'Bearer fixture-token'));
  });
  check('S3 posts the coverage and source as supplied by staff', () => {
    assert.deepEqual(JSON.parse(calls[2].options.body),
      { status: 'ready', insurer: 'Local', coverType: 'Comprehensive', sourceNote: 'Schedule' });
  });
  const blob = await api.fileBlob({ cfid: 'abc_123', name: 'my file.pdf' }, auth);
  const fileBytes = [...new Uint8Array(await blob.arrayBuffer())];
  check('S11 returns private bytes without exposing the Shenzhen URL', () => {
    assert.deepEqual(fileBytes, [0, 255, 38]);
    assert(calls.at(-1).url.endsWith('/insurance/files/abc_123/my%20file.pdf'));
  });
  const renewal = { revision: 4, partners: [{ enabled: true, 'zh-Hant': { name: 'Test' } }] };
  await api.getHkRenewal(auth);
  await api.saveHkRenewal(renewal, auth);
  check('S12 and S13 use the same bridge path and POST the entire draft unchanged', () => {
    const [read, save] = calls.slice(-2);
    assert.equal(read.url, 'https://fixture.invalid/functions/v1/honnmono-admin/insurance/hk-renewal');
    assert.equal(save.url, read.url);
    assert.equal(read.options.method, 'GET');
    assert.equal(read.options.body, undefined);
    assert.equal(save.options.method, 'POST');
    assert.deepEqual(JSON.parse(save.options.body), renewal);
  });
  const detail = [{ loc: ['body', 'partners', 1, 'url'], msg: 'must start with https://' }];
  globalThis.fetch = async () => Response.json({ detail }, { status: 422 });
  await assert.rejects(api.saveHkRenewal(renewal, auth), error => {
    assert.equal(error.status, 422);
    assert.deepEqual(error.detail, detail);
    return true;
  });
  check('S13 preserves the raw validation detail and status', () => {});
  globalThis.fetch = async () => Response.json({ code: 409, des: 'Conflict', result: null });
  await assert.rejects(api.changeClaimStage(8, { status: 'received' }, auth), /Conflict/);
  check('nonzero legacy code preserves backend des for staff', () => {});
  globalThis.fetch = async () => Response.json({ code: 409, des: 'Another case is in progress' }, { status: 409 });
  await assert.rejects(api.changeClaimStage(8, { status: 'received' }, auth), /Another case is in progress/);
  check('HTTP 409 preserves backend des for staff', () => {});
  globalThis.fetch = async () => Response.json({ detail: [{ loc: ['body', 'ncd'], msg: 'too long' }] }, { status: 422 });
  await assert.rejects(api.changeEnquiryStage(10, { status: 'assigned' }, auth), error =>
    error.message.includes('ncd：too long') && !error.message.includes('[object Object]'));
  check('structured validation error shows field and reason', () => {});
  await assert.rejects(api.listItems({ type: 'policy' }, {}));
  check('missing session cannot reach the bridge', () => {});
} finally { globalThis.fetch = originalFetch; }

const renewalBundle = await build({ entryPoints: ['src/views/honnmono/insurance/renewalLogic.js'],
  bundle: true, platform: 'node', format: 'esm', write: false });
const { newPartner, movePartner, renewalErrors } = await import(
  `data:text/javascript;base64,${Buffer.from(renewalBundle.outputFiles[0].text).toString('base64')}`);
check('new cards have independent customer copy in all three languages and start hidden', () => {
  const fresh = newPartner();
  assert.equal(fresh.enabled, false);
  assert.equal(fresh.theme, 'light');
  assert(!('logo' in fresh));
  for (const [language, code] of [['zh-Hant', '優惠碼'], ['zh-Hans', '优惠码'], ['en', 'Promo code']]) {
    assert.deepEqual(Object.keys(fresh[language]).sort(), ['codeLabel', 'copied', 'flowLabel', 'licenseLabel', 'privacy', 'terms']);
    assert.equal(fresh[language].codeLabel, code);
    assert(Object.values(fresh[language]).every(Boolean));
    fresh[language].codeLabel = '';
    assert.equal(newPartner()[language].codeLabel, code);
  }
});
check('move a card up or down without mutating the original list', () => {
  const cards = ['first', 'second', 'third'];
  assert.deepEqual(movePartner(cards, 1, -1), ['second', 'first', 'third']);
  assert.deepEqual(movePartner(cards, 1, 1), ['first', 'third', 'second']);
  assert.deepEqual(cards, ['first', 'second', 'third']);
});
check('loc separates card fields, nested step errors and whole-list errors', () => {
  assert.deepEqual(renewalErrors([
    { loc: ['body', 'partners', 1, 'url'], msg: 'bad link' },
    { loc: ['body', 'partners', 0, 'en', 'steps', 2, 1], msg: 'missing' },
    { loc: ['body', 'partners'], msg: 'too many' },
  ]), { cards: { 1: ['url：bad link'], 0: ['en.steps.2.1：missing'] }, general: ['partners：too many'] });
});

const logicBundle = await build({ entryPoints: ['src/views/honnmono/insurance/viewLogic.js'],
  bundle: true, platform: 'node', format: 'esm', write: false });
const logic = await import(`data:text/javascript;base64,${Buffer.from(logicBundle.outputFiles[0].text).toString('base64')}`);
check('submitted claim has first step complete and second current', () => {
  const stages = [['submitted'], ['received'], ['result']];
  assert.equal(logic.claimActiveStep('submitted', stages), 1);
  assert.equal(logic.claimActiveStep('cancelled', stages), -1);
  assert.equal(logic.claimActiveStep('result', stages), 2);
});
check('user cancellation has its own enquiry activity label', () => {
  assert.equal(logic.enquiryEventTitle({ actor: 'user', stage: 'submitted' }), '提交詢價');
  assert.equal(logic.enquiryEventTitle({ actor: 'user', stage: 'cancelled' }), '使用者取消詢價');
});
check('previous policy fills blank fields without overwriting staff edits or note', () => {
  assert.deepEqual(logic.fillEmptyPolicyFields({ insurer: 'New', coverEnd: '', note: 'Mine' },
    { insurer: 'Old', coverEnd: '2027-12-31', note: 'Unreadable' }),
  { insurer: 'New', coverEnd: '2027-12-31', note: 'Mine' });
});

const commonSource = await readFile('src/views/honnmono/insurance/Common.jsx', 'utf8');
const documentCode = (await transform(commonSource.slice(commonSource.indexOf('function DocumentRow('))
  .replace('export function Documents(', 'function Documents('), { loader: 'jsx' })).code;
const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Documents, DocumentRow } = new Function('React', 'useState', 'useEffect', 'useT',
  'formatFeedbackTime', 'fileBlob', 'DOC_KINDS', `${documentCode}\nreturn { Documents, DocumentRow };`)(
  React, React.useState, React.useEffect, () => ({ t: (text, params) =>
    text.replace('{version}', params?.version ?? '') }), () => '2026-10-01', () => null,
  [['policy_doc', '保單文件']]);
const files = [
  { id: 1, kind: 'policy_doc', version: 1, status: 'uploaded', name: 'front.png' },
  { id: 2, kind: 'policy_doc', version: 2, status: 'uploaded', name: 'back.png' },
  { id: 3, kind: 'policy_doc', version: 3, status: 'removed', name: 'removed.png' },
];
check('same-kind active files all render; removed file stays collapsed and cannot open', () => {
  const markup = renderToStaticMarkup(React.createElement(Documents, { documents: files, options: {}, lang: 'zh' }));
  assert(markup.includes('front.png') && markup.includes('back.png'));
  assert(!markup.includes('removed.png'));
  const removed = renderToStaticMarkup(React.createElement(DocumentRow,
    { document: files[2], options: {}, onPreview: () => {}, lang: 'zh' }));
  assert(removed.includes('disabled'));
});

function dictionary(source, lang) {
  const marker = `const DICT_${lang} = `;
  const start = source.indexOf(marker) + marker.length;
  const base = vm.runInNewContext(`(${source.slice(start, source.indexOf('\n};', start) + 2)})`);
  const additions = [...source.matchAll(new RegExp(`Object\\.assign\\(DICT_${lang}, (\\{[\\s\\S]*?\\})\\);`, 'g'))]
    .map(match => vm.runInNewContext(`(${match[1]})`));
  return Object.assign(base, ...additions);
}
const current = await readFile('src/i18n.jsx', 'utf8');
for (const lang of ['EN', 'FR']) {
  const marker = `const DICT_${lang} = `;
  const start = current.indexOf(marker) + marker.length;
  const base = vm.runInNewContext(`(${current.slice(start, current.indexOf('\n};', start) + 2)})`);
  const extensions = [...current.matchAll(new RegExp(`Object\\.assign\\(DICT_${lang}, (\\{[\\s\\S]*?\\})\\);`, 'g'))]
    .map(match => vm.runInNewContext(`(${match[1]})`));
  const now = Object.assign({}, base, ...extensions);
  check(`P8 extensions preserve base ${lang} translations`, () => {
    for (const extension of extensions) for (const [key, value] of Object.entries(extension)) {
      if (Object.hasOwn(base, key)) assert.equal(value, base[key], `${lang} changed ${key}`);
    }
  });
  const paths = ['src/views/honnmono/AppInsurance.jsx',
    ...(await readdir('src/views/honnmono/insurance')).filter(file => /\.jsx?$/.test(file))
      .map(file => `src/views/honnmono/insurance/${file}`)];
  const keys = new Set();
  for (const path of paths) {
    const source = await readFile(path, 'utf8');
    assert(source.split('\n').length < 300, `${path} exceeds 300 lines`);
    assert(!/老闆|老板/.test(source));
    for (const match of source.matchAll(/'([^'\n]*[\u3400-\u9fff][^'\n]*)'/g)) keys.add(match[1]);
  }
  check(`all ${keys.size} UI strings have ${lang} copy`, () => {
    for (const key of keys) assert(now[key], `${lang} missing ${key}`);
  });
}
if (process.env.PLAYWRIGHT_MODULE || process.argv.includes('--ui')) {
  const { exerciseInsurance } = await import('./test-insurance-ui.mjs');
  await exerciseInsurance(check);
}
console.log(`INSURANCE_SELF_CHECK=${checks}/${checks}`);
