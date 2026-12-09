// The exact production page, with only synthetic image fixtures and a seeded
// test save. No providers, real browser profile, game save or cache is used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { LEVEL_INTRO_VERSION, SCENE_IMAGE_CONTRACT_VERSION, SCENE_IMAGE_QUALITY_VERSION,
  SCENE_TEXT_CONTRACT_VERSION, SCENE_TEXT_VALIDATOR_VERSION, sceneTextFingerprint } from '../src/content-contract.js';

const colors = [[230, 29, 44], [29, 183, 91], [31, 75, 230], [240, 201, 32]];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const source = await Promise.all([[1024, 932], [1024, 1024], [1360, 1024]].map(async ([width, height]) => {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 3;
    const corner = (x < width * .15 || x > width * .85) && (y < height * .15 || y > height * .85)
      ? Number(y > height * .85) * 2 + Number(x > width * .85) : -1;
    const color = colors[corner] ?? [88, 98, 98];
    pixels[offset] = color[0]; pixels[offset + 1] = color[1]; pixels[offset + 2] = color[2];
  }
  const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
  return { width, height, bytes, hash: sha(bytes) };
}));

const dist = path.resolve(process.env.BACKROOM_TEST_WEB_DIST || 'dist');
const entry = await readFile(path.join(dist, 'index.html'));
const narrative = Array.from({ length: 8 }, (_, index) => `第${index + 1}段使用模拟正文，只检验版式，不做文学验收。`.repeat(5)).join('\n\n');
assert.ok(narrative.match(/\p{Script=Han}/gu).length >= 620, 'presentation fixture is not a short story');
const scene = { narrative, situation: '仅检查页面原图展示。', statusText: '仅用于隔离检查。',
  textContractVersion: SCENE_TEXT_CONTRACT_VERSION, imageContractVersion: SCENE_IMAGE_CONTRACT_VERSION,
  suggestedActions: ['原地观察'], textQuality: { passed: true, validatorVersion: SCENE_TEXT_VALIDATOR_VERSION,
    sourceReview: { completed: true, progressReviewCompleted: true, narrativeSha256: sha(narrative), sourceSha256: sha('synthetic UI fixture') } } };
const author = 'FixtureAuthor'.repeat(8);
const workTitle = '摄影作品页（隔离样本）';
const sceneImages = source.map(({ hash }, index) => ({ id: `presentation-${index}`, source: index < 2 ? 'wiki' : 'generated',
  url: `/fixture-image/${index}`, promptSlot:index, caption: `比例检查原图 ${index + 1}`, qualityVerified: true,
  qualityVersion: SCENE_IMAGE_QUALITY_VERSION, semanticReviewRequired: false, visualReviewStatus: 'joint-reviewed',
  semanticContractDigest: 'synthetic-presentation', finalTextDigest: 'synthetic-no-real-approval', finalTextFingerprint: sceneTextFingerprint(scene),
  ...(index < 2 ? { credit: { imageLicenseVerified: true, permissionScope: 'this-image', creator: author,
    creatorLink: 'https://fixture.invalid/author', sourcePage: 'https://fixture.invalid/source',
    ...(index === 1 ? {workPage: 'https://fixture.invalid/photo', workTitle} : {}),
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', modifications: '未修改原始像素' } } : {}),
  assetHash: hash }));
const introUrl = 'https://backrooms-wiki-cn.wikidot.com/level-37';
const introText = '独立的显示层测试。';
const save = { runId: 'isolated-original-image-layout', turnCount: 3, levelTurn: 3,
  currentLevel: { slug: 'level-37', title: '隔离版式测试场景', levelIntroContractVersion: LEVEL_INTRO_VERSION,
    levelIntroSource: { url: introUrl, archiveHash: sha(introText) }, levelIntroSections: [{ id: 'space',
      items: [{ text: introText, evidence: introText, sourceRef: { url: introUrl, entryIndex: 0 } }] }] },
  currentScene: { ...scene, sceneImages }, player: { hp: 95 }, inventory: [], history: [], logs: [] };
function saveForParagraphCount(paragraphCount) {
  if (paragraphCount === 8) return save;
  const parts = narrative.split('\n\n');
  const size = parts.length / paragraphCount;
  const body = Array.from({ length: paragraphCount }, (_, index) => parts.slice(index * size, (index + 1) * size).join('')).join('\n\n');
  const currentScene = { ...scene, narrative: body, textQuality: { ...scene.textQuality,
    sourceReview: { ...scene.textQuality.sourceReview, narrativeSha256: sha(body) } } };
  return { ...save, currentScene: { ...currentScene, sceneImages: sceneImages.map(image => ({ ...image,
    finalTextFingerprint: sceneTextFingerprint(currentScene) })) } };
}
const unexpected = []; const external = []; const served = [];
const contentTypes = { '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  try {
    if (pathname === '/') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(entry);
    const fixture = pathname.match(/^\/fixture-image\/([0-2])$/u);
    if (fixture) {
      const item = source[Number(fixture[1])];
      served.push({ index: Number(fixture[1]), hash: sha(item.bytes) });
      return response.writeHead(200, { 'Content-Type': 'image/png' }).end(item.bytes);
    }
    if (/^\/assets\/[\da-z._-]+$/iu.test(pathname) || pathname === '/favicon.ico') {
      return response.writeHead(200, { 'Content-Type': contentTypes[path.extname(pathname)] ?? 'image/x-icon' })
        .end(await readFile(path.join(dist, pathname.slice(1))));
    }
    unexpected.push(pathname); return response.writeHead(404).end();
  } catch { unexpected.push(pathname); return response.writeHead(500).end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const output = `artifacts/gameplay-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-scene-image-presentation-ui`;
await mkdir(output, { recursive: true });
let browser;
try {
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) {
    if (!/Executable doesn't exist/u.test(error.message)) throw error;
    browser = await chromium.launch({ headless: true, channel: 'msedge' });
  }
  const reports = [];
  for (const [screen, width, paragraphCount] of [['desktop', 1280, 8], ['mobile', 390, 8], ['narrow-mobile', 320, 8],
    ['one-paragraph-mobile', 390, 1], ['two-paragraph-mobile', 390, 2]]) {
    const testedSave = saveForParagraphCount(paragraphCount);
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    try {
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) { external.push(url.origin); return route.abort(); }
        return route.continue();
      });
      const page = await context.newPage(); const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(value => localStorage.setItem('backrooms-save-v1', value), JSON.stringify(testedSave));
      await page.goto(origin);
      await page.getByRole('button', { name: '继续游戏', exact: true }).click();
      // Keep the actual stored prose, even if it's a long single paragraph;
      // all three separately certified fixture originals must have a place.
      const paragraphs = page.locator('.narrative-paragraph-group > p');
      await paragraphs.first().waitFor();
      assert.deepEqual(await paragraphs.allTextContents(), testedSave.currentScene.narrative.split('\n\n'));
      const figures = page.locator('.narrative-paragraph-group .image-tile');
      assert.equal(await figures.count(), 3, `${screen}: maintain all three independent inline frames`);
      for (let index = 0; index < source.length; index++) {
        const figure = figures.nth(index); const image = figure.locator('img');
        assert.equal(await image.getAttribute('alt'), testedSave.currentScene.sceneImages[index].caption);
        await image.scrollIntoViewIfNeeded();
        await image.evaluate(el => el.decode());
        await image.hover();
        const geometry = await image.evaluate(el => {
          const rect = el.getBoundingClientRect(); const style = getComputedStyle(el);
          return { width: rect.width, height: rect.height, left: rect.left, right: rect.right,
            naturalWidth: el.naturalWidth, naturalHeight: el.naturalHeight, filter: style.filter, fit: style.objectFit };
        });
        const { width: imageWidth, height: imageHeight, hash } = source[index];
        assert.equal(geometry.filter, 'none', `${screen}: neither default nor hover recolors the photo`);
        assert.equal(geometry.fit, 'contain');
        assert.equal(geometry.naturalWidth, imageWidth); assert.equal(geometry.naturalHeight, imageHeight);
        assert.ok(Math.abs(geometry.height - geometry.width * imageHeight / imageWidth) < 1, `${screen}: native aspect`);
        assert.ok(geometry.left >= 0 && geometry.right <= width, `${screen}: no horizontal crop or overflow`);
        const screenshot = await image.screenshot({ path: `${output}/${screen}-${index + 1}.png` });
        const { data, info } = await sharp(screenshot).raw().toBuffer({ resolveWithObject: true });
        for (const [corner, expected] of colors.entries()) {
          const x = Math.round(info.width * (corner % 2 ? .94 : .06));
          const y = Math.round(info.height * (corner >= 2 ? .94 : .06));
          const start = (y * info.width + x) * info.channels;
          assert.deepEqual([...data.subarray(start, start + 3)], expected, `${screen}: image ${index + 1} intact colored corner ${corner + 1}`);
        }
        const response = await page.request.get(`${origin}/fixture-image/${index}`);
        assert.equal(sha(await response.body()), hash, `${screen}: full original bytes over HTTP`);
      }
      const credit = figures.first().locator('figcaption'); await credit.scrollIntoViewIfNeeded();
      const creditText = await credit.innerText();
      assert.match(creditText, /原图来源.*CC BY-SA 4\.0.*未修改原始像素/u);
      assert.ok(creditText.includes(author));
      assert.equal(await credit.getByRole('link', { name: '原图来源', exact: true }).getAttribute('href'), 'https://fixture.invalid/source');
      const citedCredit = figures.nth(1).locator('figcaption');
      for (const [name, href] of [[workTitle,'https://fixture.invalid/photo'],['层级出处','https://fixture.invalid/source'],
        [author,'https://fixture.invalid/author'],['CC BY-SA 4.0','https://creativecommons.org/licenses/by-sa/4.0/']]) {
        assert.equal(await citedCredit.getByRole('link',{name,exact:true}).getAttribute('href'), href);
      }
      assert.equal(await figures.nth(2).locator('figcaption').count(), 0, 'no photography credit invented for a generated frame');
      const fits = await credit.evaluate(el => {
        const rect = el.getBoundingClientRect(); const frame = el.parentElement.getBoundingClientRect();
        const image = el.parentElement.querySelector('img').getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.top >= image.bottom && rect.bottom <= frame.bottom && rect.width <= frame.width
          && el.scrollWidth <= el.clientWidth && style.visibility === 'visible' && style.display !== 'none';
      });
      assert.ok(fits, `${screen}: credit lies below image, wraps, and fits the figure`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${screen}: document does not overflow`);
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => localStorage.getItem('backrooms-save-v1')), JSON.stringify(testedSave));
      await figures.first().screenshot({ path: `${output}/${screen}-credit.png` });
      reports.push({ screen, viewportWidth: width, paragraphCount, threeFrames: true, cornerPixelsUnchanged: 12,
        sourceOriginalSha256: source.map(item => item.hash), nativeAspect: true, captionVisible: true,
        workAndLayerAttributionDistinct: true, noHorizontalOverflow: true });
    } finally { await context.close(); }
  }
  // An expired legacy operation may retrieve an already approved result,
  // never generate one. If localStorage rejects it, retry only the write.
  const pc = await browser.newContext();
  let statusReads=0, resultReads=0;
  try {
    const legacy = structuredClone(save);
    legacy.currentScene.generationOperationId='isolated-legacy-original';
    legacy.currentScene.sceneImages=legacy.currentScene.sceneImages.map(i=>({...i,qualityVersion:'legacy'}));
    await pc.route('**/*', async route=>{
      const u=new URL(route.request().url());
      if(u.origin!==origin) { external.push(u.origin); return route.abort(); }
      if(u.pathname==='/api/generation/status') { statusReads++; return route.fulfill({json:{known:true,remainingMs:0}}); }
      if(u.pathname==='/api/images/regenerate-scene') {
        assert.equal(route.request().headers()['x-read-only-generation-result'],'1');
        assert.equal(route.request().headers()['x-generation-operation'],'isolated-legacy-original');
        resultReads++; return route.fulfill({json:{sceneImages}});
      }
      return route.continue();
    });
    const page=await pc.newPage();
    await page.addInitScript(value=>{
      if(!localStorage.getItem('backrooms-save-v1')) localStorage.setItem('backrooms-save-v1',value);
      const original=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v) {
        if(window.testDenyWrite && k==='backrooms-save-v1') throw new DOMException('quota','QuotaExceededError');
        return original.call(this,k,v);
      };
    },JSON.stringify(legacy));
    await page.goto(origin); await page.getByRole('button', { name: '继续游戏', exact: true }).click();
    const pic=page.locator('.narrative-paragraph-group img').first(); await pic.waitFor();
    const oldStored=await page.evaluate(()=>{ window.testDenyWrite=true; return localStorage.getItem('backrooms-save-v1'); });
    await pic.dispatchEvent('error'); await page.getByRole('button',{name:'重试图片',exact:true}).click();
    const writeButton=page.getByRole('button',{name:'重试保存',exact:true}); await writeButton.waitFor({timeout:10000});
    assert.equal(await page.evaluate(()=>localStorage.getItem('backrooms-save-v1')),oldStored);
    await page.evaluate(()=>{window.testDenyWrite=false;}); await writeButton.click();
    await page.waitForFunction(expected=>JSON.parse(localStorage.getItem('backrooms-save-v1')).currentScene.sceneImages[0].qualityVersion===expected,sceneImages[0].qualityVersion);
    await page.reload(); await page.getByRole('button', { name: '继续游戏', exact: true }).click(); await pic.waitFor();
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('backrooms-save-v1')).currentScene.sceneImages.map(i=>i.assetHash)),sceneImages.map(i=>i.assetHash));
    assert.deepEqual([statusReads,resultReads],[1,1]);
  } finally { await pc.close(); }
  assert.ok(served.every(({ index, hash }) => hash === source[index].hash));
  assert.deepEqual(unexpected, []); assert.deepEqual(external, []);
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, reports, externalRequests: 0,
    storageDeniedThenRestored:{statusReads,readOnlyResultReads:resultReads,newGenerationCalls:0,reloadVerified:true},
    modelCalls: 0, realSaveReadOrWritten: false, fixturePixelsOnly: true }, null, 2));
  console.log(JSON.stringify({ output, passed: true, viewports: reports.length, originalCornerSamples: reports.length * 12, externalRequests: 0 }));
} finally {
  await browser?.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve));
}
