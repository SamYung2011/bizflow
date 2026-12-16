import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
// Every browser request is fulfilled in-process, including the actual bridge client calls.
const origin = 'http://127.0.0.1:5716';
const prefix = '/functions/v1/honnmono-admin/support';
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
    import AppSupport from './src/views/honnmono/AppSupport.jsx';
    import { I18nProvider, useT } from './src/i18n.jsx';
    function LanguageControl() {
      const { setLang } = useT();
      React.useEffect(() => { window.fixtureLanguage = setLang; }, [setLang]);
      return null;
    }
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const session = {access_token:'fixture',user:{id:'staff',email:'staff@example.test'}};
    createRoot(document.querySelector('main')).render(<QueryClientProvider client={client}>
      <I18nProvider><LanguageControl/><AppSupport session={session}/></I18nProvider></QueryClientProvider>);
  ` },
  jsx: 'automatic',
  define: { 'import.meta.env': JSON.stringify({ VITE_SUPABASE_URL: origin, VITE_SUPABASE_ANON_KEY: 'fixture' }),
    'process.env.NODE_ENV': '"production"' }, bundle: true, outfile: 'fixture.js', write: false,
});
const assets = new Map(bundle.outputFiles.map(file => [file.path.split('/').pop(), file.contents]));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 950 } });
const page = await context.newPage();
page.setDefaultTimeout(9000);
const evidence = process.env.EVIDENCE_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
const shots = async name => { if (evidence) await page.screenshot({ path: join(evidence, name + '.png') }); };
const rows = Array.from({length:67}, (_, i) => ({
  id:i+1, userId:i+1, userNickname:'客服測試 ' + String(i+1).padStart(2,'0'),
  status:'open', lastSenderRole: i === 66 ? 'staff' : 'user', source:'manual', category:i<31 ? '訂單問題':'充電問題',
  lastMessagePreview:'請協助確認', lastMessageAt:Date.now()-i*60000, staffReadMsgId:0,
}));
const requests = [], uploads = [], posts = [], saved = new Map(), bytes = new Map();
const errors = [], unexpected = [];
page.on('pageerror', error => errors.push(error.message));
const firstFailures = new Set(['電費.jpg','收據.jpg']);
const reply = page.getByRole('textbox', { name:'回覆使用者' });
const row = id => page.locator('.support-conversation').filter({hasText:'客服測試 ' + String(id).padStart(2,'0')});
async function choose(id) {
  await row(id).click();
  await page.locator('.customer-name-button').filter({hasText:'客服測試 ' + String(id).padStart(2,'0')}).waitFor();
}
async function clickTwice(locator) { await locator.evaluate(button => { button.click(); button.click(); }); }
const tests = [];
async function check(name, action) { await action(); tests.push(name); console.log('PASS', name); }
await context.route('**/*', async route => {
  const req = route.request(), url = new URL(req.url());
  if (url.origin === origin && url.pathname === '/') return route.fulfill({contentType:'text/html',
    body:'<meta charset="utf-8"><style>body{margin:24px;background:#f3f5f9;font-family:sans-serif}</style><link rel="stylesheet" href="/fixture.css"><main></main><script src="/fixture.js"></script>'});
  const asset = assets.get(url.pathname.slice(1));
  if (url.origin === origin && asset) return route.fulfill({body:Buffer.from(asset),contentType:url.pathname.endsWith('.js')?'text/javascript':'text/css'});
  const path = url.pathname.slice(prefix.length), method = req.method();
  const ok = (result, extra = {}) => route.fulfill({json:{code:0, des:'success', result, ...extra}});
  if (url.origin === origin && url.pathname.startsWith(prefix + '/')) {
    const p = Object.fromEntries(url.searchParams);
    if (path === '/conversations' && method === 'GET') {
      requests.push(p);
      const matches = rows.filter(r => (!p.category || r.category===p.category) && r.status===p.status
        && (!p.filter || (p.filter==='waiting_staff' ? r.lastSenderRole!=='staff' : r.lastSenderRole==='staff')));
      return ok(matches.slice((p.page-1)*p.size,p.page*p.size),p.category ? {total:matches.length} : {});
    }
    const chat = /^\/conversations\/(\d+)(\/messages)?$/.exec(path);
    if (chat && method==='GET') {
      const id=Number(chat[1]);
      return ok(chat[2] ? [...saved.values()].filter(m=>m.conversationId===id && m.id>Number(p.afterId||0)) : rows.find(r=>r.id===id));
    }
    if (path==='/upload' && method==='POST') {
      const name=req.postDataJSON().filelist[0].filename, cfid='img-'+(uploads.length+1);
      uploads.push({name,cfid});
      return ok({filelist:[{cfid,cfinfo:{method:'POST',url:prefix+'/upload/'+cfid}}]});
    }
    if (path.startsWith('/upload/') && method==='POST') {
      const cfid=path.split('/').pop(), name=uploads.find(f=>f.cfid===cfid).name;
      if (firstFailures.delete(name)) return route.fulfill({status:503,body:'fixture upload error'});
      bytes.set(cfid, req.postDataBuffer());
      return ok({});
    }
    if (chat?.[2] && method==='POST') {
      const body=req.postDataJSON(); posts.push({...body,conversationId:Number(chat[1])});
      if (posts.length===1) return route.fulfill({status:503,json:{detail:'fixture send error'}});
      const firstAttempt = !saved.has(body.clientMsgId);
      if (firstAttempt) saved.set(body.clientMsgId,{...body,id:800+saved.size,conversationId:Number(chat[1]),
        senderRole:'staff',senderName:'staff@example.test',createdAt:Date.now()});
      if (firstAttempt && body.content === '回執遺失') return route.fulfill({status:504,json:{detail:'fixture lost acknowledgement'}});
      return ok(saved.get(body.clientMsgId));
    }
    if (path.startsWith('/files/') && bytes.has(path.split('/')[2])) return route.fulfill({contentType:'image/jpeg',body:bytes.get(path.split('/')[2])});
  }
  unexpected.push(method+' '+url.pathname); return route.abort();
});
try {
  await page.goto(origin);
  await choose(1);
  await check('A 的圖片處理中切到 B，B 的草稿獨立，切回 A 保留文字和三張圖',async()=>{
    await reply.fill('請核對這次充電的收據。');
    const png = await page.evaluate(()=>{
      const c=document.createElement('canvas'); c.width=360; c.height=200;
      const ctx=c.getContext('2d');ctx.fillStyle='#e8eff8';ctx.fillRect(0,0,360,200);
      ctx.fillStyle='#293c55';ctx.font='24px sans-serif';ctx.fillText('充電記錄',24,48);ctx.fillText('12.8 kWh',24,112);
      const decode=window.createImageBitmap,gate=new Promise(resolve=>window.resumeDecode=resolve);
      window.createImageBitmap=async(...args)=>{await gate;return decode(...args);};
      return c.toDataURL().split(',')[1];
    });
    await page.locator('input[type=file]').setInputFiles(['電費','車站','收據'].map(name=>({name:name+'.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})));
    await choose(2);assert.equal(await reply.inputValue(),''); await reply.fill('稍後跟進 B');
    await page.evaluate(()=>window.resumeDecode());await choose(1);
    await page.locator('.support-attachment-previews img').nth(2).waitFor();
    assert.equal(await reply.inputValue(),'請核對這次充電的收據。'); await shots('01-draft');
  });
  await check('兩張失敗各標在自己的圖上，成功圖可預覽，消息尚未提交',async()=>{
    await page.getByRole('button',{name:'傳送訊息'}).click();
    await page.getByRole('button',{name:'重傳附件：收據.jpg'}).waitFor();
    assert.equal(await page.getByText('上傳失敗',{exact:true}).count(),2);
    assert.equal(await page.getByRole('button',{name:'開啟圖片：車站.jpg'}).count(),1);
    assert.equal(posts.length,0);await shots('02-upload-failed');
  });
  await check('英文和法文的上傳失敗標籤及重傳按鈕指出檔名', async () => {
    for (const [lang, label, name] of [['en','Upload failed','Retry upload: 收據.jpg'], ['fr','Échec du transfert','Réessayer le transfert de 收據.jpg']]) {
      await page.evaluate(value => window.fixtureLanguage(value), lang);
      const button = page.getByRole('button', {name});
      await button.waitFor();
      assert.equal(await button.innerText(), label);
    }
    await page.evaluate(() => window.fixtureLanguage('zh'));
  });
  await check('重點同一張只重傳一次，其他失敗圖等待點選',async()=>{
    await clickTwice(page.getByRole('button',{name:'重傳附件：收據.jpg'}));
    await page.getByRole('button',{name:'開啟圖片：收據.jpg'}).waitFor();
    assert.deepEqual(uploads.map(u=>u.name),['電費.jpg','車站.jpg','收據.jpg','收據.jpg']);
    assert.equal(posts.length,0);
  });
  await check('全部圖成功才送消息；提交失敗只在消息旁標未送出',async()=>{
    await page.getByRole('button',{name:'重傳附件：電費.jpg'}).click();
    await page.getByRole('button',{name:'未送出'}).waitFor();
    assert.equal(await page.getByText('上傳失敗',{exact:true}).count(),0);
    assert.deepEqual(posts[0].attachments.map(a=>a.cfid),['img-5','img-2','img-4']);await shots('03-message-failed');
  });
  await check('消息未送出的英文和法文均可見', async () => {
    for (const [lang, name] of [['en','Not sent'], ['fr','Non envoyé']]) {
      await page.evaluate(value => window.fixtureLanguage(value), lang);
      await page.getByRole('button', {name, exact:true}).waitFor();
    }
    await page.evaluate(() => window.fixtureLanguage('zh'));
  });
  await check('重發使用原消息號和附件，連點只送一則，B 的草稿仍在',async()=>{
    await choose(2);assert.equal(await reply.inputValue(),'稍後跟進 B');await choose(1);
    assert.equal(await reply.inputValue(),'');assert.equal(await page.locator('.support-attachment-previews img').count(),0);
    await clickTwice(page.getByRole('button',{name:'未送出'}));
    await page.locator('[data-message-id="800"]').waitFor();
    assert.deepEqual(posts[1],posts[0]);assert.equal(posts.length,2);assert.equal(saved.size,1);assert.equal(uploads.length,5);
  });
  const filter=page.getByRole('combobox',{name:'按類型篩選'});
  await check('按類型首屏即查到原本排在第 32 位的會話，總數含未載入頁',async()=>{
    await filter.selectOption('充電問題');await row(32).waitFor(); await page.getByText('35 條會話',{exact:true}).waitFor();
    assert.equal(await page.locator('.support-conversation').count(),30);
    assert(requests.some(p=>p.category==='充電問題' && p.page==='1' && p.filter==='waiting_staff'));await shots('04-category');
  });
  await check('第二頁帶相同類型，滿足總數便停止；處理中獨立計數',async()=>{
    await page.getByRole('button',{name:'載入更多會話'}).click();await row(66).waitFor({state:'attached'});
    assert.equal(await page.locator('.support-conversation').count(),35);
    assert(requests.some(p=>p.category==='充電問題' && p.page==='2' && p.size==='30' && p.filter==='waiting_staff'));
    assert.equal(await page.getByRole('button',{name:'載入更多會話'}).count(),0);
    await page.getByRole('tab',{name:'處理中'}).click();await row(67).waitFor();
    assert.equal(await page.locator('.support-conversation').count(),1);
    assert(requests.some(p=>p.filter==='active_staff' && p.category==='充電問題'));
  });
  await check('取消類型恢復舊請求；刷新後沒有草稿',async()=>{
    await filter.selectOption('');await page.getByRole('tab',{name:'待回覆'}).click();await choose(2);
    assert.equal(await reply.inputValue(),'稍後跟進 B');assert(!('category' in requests.at(-1)));
    await page.reload();await choose(2);assert.equal(await reply.inputValue(),'');
  });
  await check('純文字已入庫但回執遺失時，重試仍只有一條記錄', async () => {
    await reply.fill('回執遺失');
    await page.getByRole('button',{name:'傳送訊息'}).click();
    const retry = page.getByRole('button',{name:'未送出'});
    await retry.waitFor();await clickTwice(retry);
    await page.locator('[data-message-id="801"]').waitFor();
    const attempts = posts.filter(body => body.content === '回執遺失');
    assert.equal(attempts.length,2);assert.deepEqual(attempts[0], attempts[1]);
    assert.equal([...saved.values()].filter(message => message.content === '回執遺失').length,1);
    assert.equal(uploads.length,5);
  });
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('SUPPORT_UX_UI='+tests.length+'/'+tests.length+'; real requests: 0');
} catch (error) {
  console.error({errors,unexpected,requests,screen:(await page.locator('body').innerText()).slice(0,500)});
  throw error;
} finally { await browser.close(); }
