import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';

import { checkImageQuality } from './quality-filter.js';
import { buildImageSemanticContract } from './semantic-gate.js';

test('材质像素猜测可移交真实联合复核，但候选没有语义批准，人物与分辨率仍是硬门', async () => {
  const buffer = await sharp({ create: { width: 1024, height: 932, channels: 3, background: { r: 180, g: 130, b: 60 } } }).jpeg().toBuffer();
  const visualSpec = { evidenceText: '暖灯下的瓷砖', semanticContract: buildImageSemanticContract({ currentEvidence: '暖灯下的瓷砖' }) };
  const options = { visualSpec, checkText: false, personDetector: async () => ({ people: [], version: 'test-only' }) };
  const local = await checkImageQuality(buffer, options);
  assert.equal(local.valid, false);
  const deferred = await checkImageQuality(buffer, { ...options, semanticReview: 'joint' });
  assert.equal(deferred.valid, true); assert.equal(deferred.metrics.semanticReviewRequired, true);
  assert.ok(deferred.metrics.semanticPrecheckIssues.includes('required_material_mismatch'));
  const tooSmall = await checkImageQuality(buffer, { ...options, semanticReview: 'joint', minWidth: 2048 });
  assert.equal(tooSmall.valid, false);
  const person = await checkImageQuality(buffer, { ...options, semanticReview: 'joint', personDetector: async () => ({ people: [{ score: 0.99 }] }) });
  assert.equal(person.valid, false);
});

function c1388Contract(overrides = {}) {
  return buildImageSemanticContract({
    levelSlug: 'level-c-1388',
    narrative: '橙红色长廊一直伸向远处，棕灰条纹地毯盖住地面。',
    situation: '封堵的窗户沿墙排列，窗后完全不可见。',
    currentEvidence: '橙红色长廊；棕灰条纹地毯；封堵窗户',
    sourceEvidence: '室内迷宫由长廊连接，墙面为暖橙红色。',
    whitelistEvidence: '长廊；条纹地毯；封堵窗户',
    ...overrides,
  });
}

async function makeC1388Image({ wrong = false } = {}) {
  const width = 800;
  const height = 800;
  const channels = 3;
  const data = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = ((y * width) + x) * channels;
      let color;
      if (wrong) {
        color = y > 490 ? [46, 76, 65] : [75, 91, 83];
        if (x >= 365 && x <= 435 && y >= 330 && y <= 690) color = [18, 22, 20];
        if (x >= 378 && x <= 422 && y >= 270 && y < 330) color = [190, 118, 76];
      } else if (y > 480) {
        const stripe = Math.floor((x + y) / 18) % 2;
        color = stripe ? [118, 76, 52] : [151, 104, 68];
      } else {
        color = [188, 76 + (x % 9), 44];
        if ((x > 100 && x < 250 || x > 550 && x < 700) && y > 120 && y < 350) {
          color = [50, 34, 29];
        }
      }
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
    }
  }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

test('图片绑定分别响应最终正文和视觉事实变化', () => {
  const base = c1388Contract();
  const textChanged = c1388Contract({ narrative: '橙红长廊的尽头现在多出一道封死的转角。' });
  const factsChanged = c1388Contract({ currentEvidence: '白色瓷砖大厅；浅蓝水池' });

  assert.notEqual(base.finalTextDigest, textChanged.finalTextDigest);
  assert.equal(base.visualFactsDigest, textChanged.visualFactsDigest);
  assert.notEqual(base.visualFactsDigest, factsChanged.visualFactsDigest);
  assert.notEqual(base.digest, textChanged.digest);
  assert.notEqual(base.digest, factsChanged.digest);
});

test('C-1388 暖色长廊与条纹地毯通过本地像素语义门', async () => {
  const contract = c1388Contract();
  const result = await checkImageQuality(await makeC1388Image(), {
    minWidth: 768,
    minHeight: 768,
    checkText: false,
    // This suite tests deterministic pixel heuristics; neural inference is
    // covered by the opt-in real-image script, never downloaded by npm test.
    personDetector: async () => ({ people: [], version: 'pixel-fixture' }),
    visualSpec: {
      evidenceText: '橙红长廊、棕灰条纹地毯、封堵窗户',
      semanticContract: contract,
    },
  });

  assert.equal(result.valid, true, result.issues.join(', '));
  assert.equal(result.metrics.semanticContractDigest, contract.digest);
  assert.equal(result.metrics.finalTextDigest, contract.finalTextDigest);
});

test('C-1388 灰绿色工业画面和无来源人物被硬拒绝', async () => {
  const result = await checkImageQuality(await makeC1388Image({ wrong: true }), {
    minWidth: 768,
    minHeight: 768,
    checkText: false,
    personDetector: async () => { throw new Error('cheap rejection should precede inference'); },
    visualSpec: {
      evidenceText: '橙红长廊、棕灰条纹地毯、封堵窗户',
      semanticContract: c1388Contract(),
    },
  });

  assert.equal(result.valid, false);
  assert.equal(result.metrics.semantic.figure.detected, true); // suspicion is not a person verdict
  assert.ok(result.issues.some((issue) => /palette_(?:warm_mismatch|cool_intrusion)/u.test(issue)));
});
