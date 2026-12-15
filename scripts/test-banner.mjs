import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { translateAppFeedback } from '../root-site/bizflow/app-feedback-i18n.js';
import { renderAppFramePanel } from '../root-site/bizflow/app-frame-panels.js';

const env = { VITE_SUPABASE_URL: 'https://edge.example.test', VITE_SUPABASE_ANON_KEY: 'fixture' };
const bundled = async (options) => {
  const out = await build({ bundle: true, platform: 'node', format: 'esm', write: false,
    define: { 'import.meta.env': JSON.stringify(env) }, ...options });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const api = await bundled({ entryPoints: ['src/lib/bannerApi.js'] });
const {formatFeedbackTime} = await bundled({entryPoints:['src/lib/honnmonoAdmin.js']});
const opts = { accessToken: 'test-token' };
const pathOf = url => new URL(url).pathname.replace('/functions/v1/honnmono-admin', '');

test('list renders four distinct states and respects staff embed placement', async (t) => {
  const items = Object.keys(api.bannerStates).map((state,id) => ({state,id}));
  t.mock.method(globalThis,'fetch',async(url,init) => {
    assert.equal(pathOf(url),'/banner/items');
    assert.equal(init.headers.Authorization,'Bearer test-token');
    return Response.json({code:0,result:{items}});
  });
  assert.deepEqual((await api.listBanners(opts)).items.map(row => api.bannerStates[row.state]),['上架中','已排期','已過期','已下架']);
  assert.match(renderAppFramePanel('banners','fr',k=>translateAppFeedback('fr',k),a=>a),/Bannières App.*view=appBanners&amp;|Bannières App.*view=appBanners&embed=1/);
  const root=readFileSync('root-site/bizflow/app-feedback.js','utf8');
  assert.equal(root.split('["offers", "offersTab"], ["banners", "bannersTab"]').length-1,2);
});

test('create, edit, publish, unpublish and reorder send exact bodies', async t => {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init) => {
    calls.push([pathOf(url),init.method,JSON.parse(init.body)]);
    return Response.json({code:0,result:{}});
  });
  const body={name:'banner',imageUrl:'https://assets.example.test/a.png'};
  await api.saveBanner(null,body,opts);
  await api.saveBanner(9,{name:'edited'},opts);
  await api.toggleBanner({id:9,status:0},opts);
  await api.toggleBanner({id:9,status:1},opts);
  const rows=[{id:6},{id:9},{id:3}];
  await api.reorderBanners(api.moveBanner(rows,1,-1),opts);
  assert.deepEqual(api.moveBanner(rows,0,-1),[6,9,3]);
  assert.deepEqual(api.moveBanner(rows,1,1),[6,3,9]);
  assert.deepEqual(calls,[['/banner/items','POST',body],['/banner/items/9','PATCH',{name:'edited'}],
    ['/banner/items/9','PATCH',{status:1}],['/banner/items/9','PATCH',{status:0}],
    ['/banner/items/reorder','POST',{ids:[9,6,3]}]]);
});

const minute = Date.UTC(2026, 11, 14, 16, 3); // 00:03 on December 15 in Hong Kong
const existing = { startTime: minute + 12_125, endTime: minute + 57_320 };

test('empty start uses the current minute at save time and empty end never expires', () => {
  assert.deepEqual(api.bannerTimes(null, undefined, '', minute + 59_999),
    { startTime: minute, endTime: null });
  assert.deepEqual(api.bannerTimes(existing, '', '', minute + 60_001),
    { startTime: minute + 60_000, endTime: null });
});

test('picked minutes are saved at zero seconds in Hong Kong across midnight', () => {
  assert.deepEqual(api.bannerTimes(null, '2026-12-14T23:59', '2026-12-15T00:03'),
    { startTime: minute - 240_000, endTime: minute });
});

test('untouched timestamps retain their exact values independently on edit', () => {
  assert.deepEqual(api.bannerTimes(existing), existing);
  assert.deepEqual(api.bannerTimes(existing, '2026-12-15T00:03'),
    { startTime: minute, endTime: existing.endTime });
  assert.deepEqual(api.bannerTimes(existing, undefined, '2026-12-15T00:04'),
    { startTime: existing.startTime, endTime: minute + 60_000 });
  assert.equal(api.bannerTimes({ ...existing, endTime: 0 }).endTime, 0);
});

test('both the editor and localized list show only HK hours and minutes', () => {
  assert.equal(api.hongKongInput(existing.startTime), '2026-12-15T00:03');
  assert.equal(api.hongKongInput(0), '');
  assert.equal(api.hongKongInput(null), '');
  for (const lang of ['zh', 'en', 'fr']) {
    const listed = formatFeedbackTime(existing.startTime, lang, 'ms', 'minute');
    assert.match(listed, /00:03(?!:)/);
  }
});

test('the end minimum preserves a valid old interval but blocks an earlier selected minute', () => {
  assert.equal(api.bannerEndMin(existing), '2026-12-15T00:03');
  assert.equal(api.bannerEndMin(api.bannerTimes(existing, undefined, '2026-12-15T00:03')), '2026-12-15T00:04');
  assert.equal(api.bannerEndMin(api.bannerTimes(null, '', '', minute + 43_000)), '2026-12-15T00:03');
});

test('sign, upload raw bytes through authenticated edge, then publish the same cfid', async t => {
  const file=new File(['abc'],'new.png',{type:'image/png'});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,init) => {
    const path=pathOf(url);
    calls.push(path);
    assert.equal(init.headers.Authorization,'Bearer test-token');
    if(path==='/banner/upload'){
      assert.deepEqual(JSON.parse(init.body),{filename:'new.png',size:3});
      return Response.json({code:0,result:{filelist:[{cfid:'abc',cfinfo:{url:'/functions/v1/honnmono-admin/banner/upload/abc'}}]}});
    }
    if(path.endsWith('/abc')) assert.equal(init.body,file);
    else assert.deepEqual(JSON.parse(init.body),{cfid:'abc'});
    return Response.json({code:0,result:{url:'https://img.example.test/published'}});
  });
  assert.equal((await api.uploadBanner(file,opts)).url,'https://img.example.test/published');
  assert.deepEqual(calls,['/banner/upload','/banner/upload/abc','/banner/images']);
  await assert.rejects(api.uploadBanner({size:5*1024*1024+1},opts),/attachment_too_large/);
  assert.equal(calls.length,3);
});

test('page and state labels all resolve in the actual English and French dictionaries', async () => {
  const i18n=readFileSync('src/i18n.jsx','utf8');
  const {DICT_EN,DICT_FR}=await bundled({stdin:{contents:i18n+'\nexport { DICT_EN, DICT_FR };',loader:'jsx',resolveDir:'src'}});
  const page=readFileSync('src/views/honnmono/AppBanners.jsx','utf8');
  const labels=new Set([...page.matchAll(/'([^'\n]*[\u3400-\u9fff][^'\n]*)'/g)].map(m=>m[1]));
  for(const key of [...labels,...Object.values(api.bannerStates),'語音訊息']){
    for(const dict of [DICT_EN,DICT_FR]) assert(dict[key] && dict[key]!==key,key);
  }
  for(const lang of ['en','fr']) assert.notEqual(translateAppFeedback(lang,'bannersTab'),'APP 橫幅');
});
