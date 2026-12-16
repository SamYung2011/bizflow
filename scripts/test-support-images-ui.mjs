import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const base = new URL(process.env.PREVIEW_URL || 'http://127.0.0.1:5616/task-platform/');
assert(['localhost', '127.0.0.1'].includes(base.hostname));
const evidence = process.env.EVIDENCE_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
const page = await context.newPage(), forbidden = [], errors = [];
page.setDefaultTimeout(10000);
page.on('pageerror', err => errors.push(err.message));
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (['data:', 'blob:'].includes(url.protocol) ||
      (url.origin === base.origin && ['GET', 'HEAD'].includes(route.request().method()) && !url.pathname.includes('/functions/'))) return route.continue();
  forbidden.push(route.request().method() + ' ' + url.origin + url.pathname);
  return route.abort();
});
const done = [];
async function test(name, run) { await run(); done.push(name); console.log('PASS', name); }

const reply = page.locator('.support-composer textarea'), thumbnails = page.locator('.support-attachment-previews img');
const gallery = page.locator('dialog.image-viewer[open]'), photo = gallery.locator('.image-viewer-stage img');
const shortcut = process.platform === 'darwin' ? 'Meta+v' : 'Control+v';
async function previewCount(count) {
  await page.waitForFunction(n => document.querySelectorAll('.support-attachment-previews img').length === n, count);
}
async function dispatchImages(target, event, names, type = 'image/png', size = 0) {
  return target.evaluate(async (node, { event, names, type, size }) => {
    const transfer = new DataTransfer();
    const bytes = size ? new Uint8Array(size) : await (await fetch(window.testImage)).blob();
    names.forEach(name => transfer.items.add(new File([bytes], name, { type })));
    const input = event === 'paste' ? new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
      : new DragEvent(event, { dataTransfer: transfer, bubbles: true, cancelable: true });
    node.dispatchEvent(input);
    return input.defaultPrevented;
  }, { event, names, type, size });
}
async function loaded(name) {
  await page.waitForFunction(name => {
    const image = document.querySelector('dialog[open] .image-viewer-stage img');
    return image?.alt === name && image.complete && image.naturalWidth > 0;
  }, name);
}
async function matrix() {
  return photo.evaluate(el => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return { scale: m.a, x: m.e, y: m.f };
  });
}
try {
  await page.goto(new URL('scripts/support-preview/index.html', base).href);
  assert(await page.evaluate(async path => (await import(path)).SUPPORT_MOCK, new URL('src/lib/supportApi.js', base).pathname));
  await page.getByText('LOCAL MOCK PREVIEW', { exact: true }).waitFor();
  await page.getByRole('button', { name: /Sophie Wong/ }).first().click();
  await reply.waitFor();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.origin });
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 400;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#e4edf5'; ctx.fillRect(0, 0, 640, 400);
    ctx.fillStyle = '#253c52'; ctx.font = 'bold 34px sans-serif'; ctx.fillText('Charging session', 35, 64);
    ctx.font = '23px sans-serif'; ctx.fillText('Test station 02', 35, 118);
    ctx.strokeStyle = '#146c8b'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(35, 305);
    [[125,220],[230,177],[340,192],[432,135],[565,126]].forEach(([x,y]) => ctx.lineTo(x,y)); ctx.stroke();
    window.testImage = canvas.toDataURL();
  });
  await test('plain keyboard paste keeps the original text editing behavior', async () => {
    await reply.fill('AB'); await reply.press('ArrowLeft');
    await page.evaluate(() => navigator.clipboard.writeText('文字')); await reply.press(shortcut);
    assert.equal(await reply.inputValue(), 'A文字B');
    await reply.fill('');
  });
  await test('native keyboard paste previews the clipboard image before sending', async () => {
    await page.evaluate(async () => {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await (await fetch(window.testImage)).blob() })]);
      document.querySelector('textarea').addEventListener('paste', event => { window.trustedImagePaste = event.isTrusted; }, { once: true });
    });
    await reply.press(shortcut); await previewCount(1);
    assert(await page.evaluate(() => window.trustedImagePaste));
    assert(await thumbnails.first().evaluate(img => img.complete && img.naturalWidth === 640));
    if (evidence) await page.screenshot({ path: join(evidence, 'paste.png') });
  });
  await test('multi-image paste and conversation drop retain order during overlapping preparation', async () => {
    await page.evaluate(() => {
      const decode = window.createImageBitmap;
      const gate = new Promise(resolve => { window.finishTestDecode = resolve; });
      window.createImageBitmap = async (...args) => {
        if (args[0].name === 'paste-one.png') {
          window.createImageBitmap = decode;
          await gate;
        }
        return decode(...args);
      };
    });
    assert(await dispatchImages(reply, 'paste', ['paste-one.png', 'paste-two.png']));
    assert(await dispatchImages(page.locator('.support-thread'), 'drop', ['drop.png']));
    assert(await page.getByRole('button',{name:'傳送訊息',exact:true}).isDisabled());
    assert.equal(await thumbnails.count(),1);
    await page.evaluate(() => window.finishTestDecode());
    await previewCount(4);
    assert.deepEqual((await thumbnails.evaluateAll(nodes => nodes.map(n => n.alt))).slice(1), ['paste-one.jpg','paste-two.jpg','drop.jpg']);
  });
  await test('attachment button uses the same resized JPEG preview', async () => {
    const fileInput = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '加入圖片或檔案' }).click();
    const png = await page.evaluate(() => window.testImage.split(',')[1]);
    await (await fileInput).setFiles({ name: 'picked.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await previewCount(5); assert.equal(await thumbnails.last().getAttribute('alt'), 'picked.jpg');
  });
  await test('removal immediately excludes the selected attachment', async () => {
    await page.getByRole('button', { name: /移除附件.*paste-two/ }).click();
    await previewCount(4);
    assert(!(await thumbnails.evaluateAll(nodes => nodes.map(n => n.alt))).includes('paste-two.jpg'));
  });
  await test('combined image count and per-file size reject whole batches without losing the draft', async () => {
    await dispatchImages(reply,'paste',Array.from({length:47}, (_,i) => 'extra'+i+'.png'));
    await page.getByRole('alert').filter({hasText:'50'}).waitFor();
    await dispatchImages(page.locator('.support-thread'),'drop',['large.gif'],'image/gif',20*1024*1024+1);
    await page.getByRole('alert').filter({hasText:'20 MB'}).waitFor();
    assert.equal(await thumbnails.count(), 4);
  });
  await test('mock send uploads all three input sources, omits the removed image and sends the caption once', async () => {
    const expected = await thumbnails.evaluateAll(nodes => nodes.map(n=>n.alt));
    await reply.fill('TEST-ONLY-IMAGES'); await page.getByRole('button',{name:'傳送訊息',exact:true}).click();
    await previewCount(0);
    const savedRow = page.locator('.support-message-row.is-staff').filter({hasText:'TEST-ONLY-IMAGES'});
    await savedRow.waitFor();
    await savedRow.locator('.support-spinner').waitFor({state:'detached'});
    const sent = await page.evaluate(async path => (await (await import(path)).listMessages(2)).filter(m=>m.content==='TEST-ONLY-IMAGES'), new URL('src/lib/supportMock.js',base).pathname);
    assert.equal(sent.length,1); assert.equal(sent[0].msgType,'image');
    assert.deepEqual(sent[0].attachments.map(a=>a.name),expected);
    assert(sent[0].attachments.every(a=>a.cfid.startsWith('mock-2-') && a.mime==='image/jpeg'));
  });
  await test('open a customer image at its fitted size', async () => {
    await page.getByRole('button',{name:/開啟圖片.*station-9/}).click(); await loaded('station-9.svg');
    assert.deepEqual(await matrix(),{scale:1,x:0,y:0});
  });
  await test('mouse wheel zooms around the pointer in both directions', async () => {
    const box = await photo.boundingBox(), px = box.x + box.width*.68, py = box.y + box.height*.38;
    await page.mouse.move(px,py); await page.mouse.wheel(0,-430);
    await page.waitForFunction(()=>parseInt(document.querySelector('.image-viewer-percent').textContent)>200);
    const after = await photo.boundingBox();
    assert(Math.abs((px-after.x)/after.width-.68)<.003 && Math.abs((py-after.y)/after.height-.38)<.003);
    const large = await matrix();
    if (evidence) await page.screenshot({path:join(evidence,'zoom.png')});
    await page.mouse.wheel(0,110);
    await page.waitForFunction(s=>new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.image-viewer-stage img')).transform).a<s,large.scale);
    assert((await matrix()).scale>1);
  });
  await test('drag pans the enlarged image and double-click restores fit and position', async () => {
    const before=await matrix(), b=await photo.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2); await page.mouse.down();
    await page.mouse.move(b.x+b.width/2+42,b.y+b.height/2+18,{steps:4}); await page.mouse.up();
    const after=await matrix();assert(Math.abs(after.x-before.x-42)<1 && Math.abs(after.y-before.y-18)<1);
    await photo.dblclick();assert.deepEqual(await matrix(),{scale:1,x:0,y:0});
  });
  await test('arrow keys cross between customer and staff messages in chronological order', async () => {
    await page.keyboard.press('ArrowRight');
    const first=await page.locator('.is-staff .support-attachment.image img').first().getAttribute('alt');
    await loaded(first);await page.keyboard.press('ArrowLeft');await loaded('station-9.svg');
    await page.keyboard.press('ArrowLeft');await loaded('station-8.svg');
    await page.keyboard.press('Escape');await gallery.waitFor({state:'detached'});
  });
  await test('open a staff image directly; clicking empty space dismisses the viewer',async()=>{
    await page.getByRole('button',{name:/開啟圖片.*picked.jpg/}).click();await loaded('picked.jpg');
    assert(await gallery.getByRole('button',{name:'下一張圖片'}).isDisabled());
    await gallery.locator('.image-viewer-stage').click({position:{x:12,y:12}});
    await gallery.waitFor({state:'detached'});
  });
  await test('keyboard navigation crosses a page of earlier messages without pictures',async()=>{
    const mockPath=new URL('src/lib/supportMock.js',base).pathname;
    await page.evaluate(async path => {
      const api = await import(path), staff = {operatorEmail:'fixture@example.test'};
      api.configureMock({delay:0,sendDelay:0});
      const history = await api.listMessages(2), photo = history.find(m => m.msgType === 'image').attachments[0];
      const send = (id, type, attachments) => api.sendMessage(3, {
        msgType:type, content:id, clientMsgId:id, attachments,
      }, staff);
      await send('older-demo','image',[{...photo,name:'older-demo.svg'}]);
      for (let i = 0; i < 61; i++) await send('gap-'+i,'text',[]);
      await send('newest-demo','image',[{...photo,name:'latest.svg'}]);
    }, mockPath);
    await page.getByRole('tab',{name:'處理中'}).click();
    await page.getByRole('button',{name:/Daniel Lee/}).first().click();
    await page.getByRole('button',{name:/開啟圖片.*latest.svg/}).click(); await loaded('latest.svg');
    assert.equal(await page.getByRole('button',{name:/開啟圖片.*older-demo.svg/}).count(),0);
    await page.keyboard.press('ArrowLeft'); await loaded('older-demo.svg');
    await page.keyboard.press('ArrowRight'); await loaded('latest.svg');
    await page.keyboard.press('Escape'); await gallery.waitFor({state:'detached'});
  });
  await test('failed full-size read retries the same image; viewer controls are translated', async () => {
    for (const [lang, previous, next] of [['en','Previous image','Next image'],['fr','Image précédente','Image suivante']]) {
      await page.getByLabel('Language').selectOption(lang);
      if (lang === 'en') await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = (...args) => {
          if (String(args[0]).startsWith('data:image/')) {
            window.fetch = original;
            return Promise.reject(new Error('local image read fixture'));
          }
          return original(...args);
        };
      });
      await page.locator('.support-attachment.image button').filter({has: page.locator('img[alt="latest.svg"]')}).click();
      if (lang === 'en') await gallery.getByRole('button',{name:'Could not load. Retry',exact:true}).click();
      await loaded('latest.svg');
      assert(await gallery.getByRole('button',{name:previous,exact:true}).isEnabled());
      assert(await gallery.getByRole('button',{name:next,exact:true}).isDisabled());
      await page.keyboard.press('Escape'); await gallery.waitFor({state:'detached'});
    }
    await page.getByLabel('Language').selectOption('zh');
  });
  await test('exactly 50 pending images are allowed and the 51st keeps the draft intact', async () => {
    await dispatchImages(reply,'paste',Array.from({length:50}, (_,i) => 'limit-'+i+'.png'));
    await previewCount(50);
    await dispatchImages(page.locator('.support-thread'),'drop',['limit-51.png']);
    await page.getByRole('alert').filter({hasText:'50'}).waitFor();
    assert.equal(await thumbnails.count(),50);
  });
  // Mount the components without a conversation, backend or query cache.
  await page.evaluate(async path => {
    const { mount } = await import(path);
    document.querySelector('#root').hidden = true;
    mount(document.body.appendChild(document.createElement('section')), window.testImage);
  }, new URL('scripts/support-preview/image-components.jsx',base).pathname);
  const fixture = page.locator('body > section');
  await test('isolated composer: paste and drop deliver prepared files through the same callback', async () => {
    await dispatchImages(fixture.locator('textarea'),'paste',['component-paste.png']);
    await dispatchImages(fixture.locator('[data-drop-target]'),'drop',['component-drop.png']);
    await fixture.getByRole('button',{name:'傳送訊息',exact:true}).click();
    assert.equal(await fixture.locator('[data-sent]').innerText(),'component-paste.jpg,component-drop.jpg');
  });
  await test('isolated viewer: wheel, pointer capture and double-click update only the image transform', async () => {
    await fixture.getByRole('button',{name:'Open fixture image'}).click();
    await loaded('fixture-0');
    const b=await photo.boundingBox(), x=b.x+b.width/2, y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.wheel(0,-320);
    await page.waitForFunction(()=>parseInt(document.querySelector('.image-viewer-percent').textContent)>100);
    const start=await matrix();
    await page.mouse.down();await page.mouse.move(x+35,y+25,{steps:3});await page.mouse.up();
    const end=await matrix();assert(Math.abs(end.x-start.x-35)<1 && Math.abs(end.y-start.y-25)<1);
    await photo.dblclick();assert.deepEqual(await matrix(),{scale:1,x:0,y:0});
  });
  await test('isolated viewer: arrow keys select adjacent images and Escape returns focus', async () => {
    await page.keyboard.press('ArrowRight');await loaded('fixture-1');
    await page.keyboard.press('ArrowLeft');await loaded('fixture-0');
    await page.keyboard.press('Escape');await gallery.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Open fixture image');
  });
  assert.deepEqual(errors,[]);assert.deepEqual(forbidden,[]);
  console.log('SUPPORT_IMAGES_UI='+done.length+'/'+done.length+'; external or live requests: 0');
} finally { await browser.close(); }
