import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyImageCandidates, reviewVerifiedSceneImageSet, isTrustedOfficialSceneSet, SCENE_IMAGE_QUALITY_VERSION } from './verified-candidates.js';

const spec = { evidenceText: '当前空房间', semanticContract: { evidencePresent: true, digest: 'current-scene', finalTextDigest: 'current-text' } };

test('来源候选的取消信号传入本地像素/OCR检查，不只在检查前后观察', async () => {
  const controller = new AbortController();
  await verifyImageCandidates([{ source: 'wiki' }], { signal: controller.signal, visualSpecs: [spec],
    loadAsset: async () => ({ buffer: Buffer.from('fixture-pixels') }),
    qualityCheck: async (_, options) => {
      assert.equal(options.signal, controller.signal);
      return { valid: false, score: 0, metrics: {} };
    } });
});

test('官方图与本地资产包都读实际像素，旧合格标记不能绕过当前质量门', async () => {
  for (const source of ['wiki', 'level_pack', 'generated']) {
    let read = 0;
    let checked = 0;
    const candidate = { source, qualityVerified: true, qualityVersion: 'old', semanticContractDigest: 'old' };
    const result = await verifyImageCandidates([candidate], {
      visualSpecs: [spec], loadAsset: async () => { read++; return { buffer: Buffer.from('pixels') }; },
      qualityCheck: async (buffer, options) => {
        checked++;
        assert.equal(buffer.toString(), 'pixels');
        assert.equal(options.minWidth, 1024);
        assert.equal(options.minHeight, 932);
        return { valid: false, score: 85, metrics: {} };
      },
    });
    assert.deepEqual(result, []);
    assert.equal(read, 1);
    assert.equal(checked, 1);
  }
});

test('验证通过后更新正文绑定，并过滤重复像素', async () => {
  const result = await verifyImageCandidates([{ source: 'wiki' }, { source: 'level_pack' }], {
    visualSpecs: [spec], loadAsset: async () => ({ buffer: Buffer.from('pixels') }),
    qualityCheck: async () => ({ valid: true, score: 100, metrics: { perceptualHash: '0000000000000000' } }),
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].qualityVersion, SCENE_IMAGE_QUALITY_VERSION);
  assert.equal(result[0].semanticContractDigest, 'current-scene');
  assert.equal(result[0].semanticReviewRequired, true);
  assert.equal(isTrustedOfficialSceneSet(Array.from({ length: 3 }, () => ({ ...result[0], source: 'wiki', rawUrl: 'https://example.com/image.png' }))), false);
});

test('所有来源保留当前镜头主体，官方原图不能靠空shots跳过柱体要求', async () => {
  const subjects = ['柱子', '瓷砖', '柱子'];
  const candidates = subjects.map((_, index) => ({ source: index === 1 ? 'level_pack' : 'wiki', visualFocus: '旧主体' }));
  const images = await verifyImageCandidates(candidates, {
    visualSpecs: subjects.map((focusObject) => ({ ...spec, focusObject })),
    loadAsset: async () => ({ buffer: Buffer.from('fixture') }),
    qualityCheck: async () => ({ valid: true, score: 100, metrics: {} }),
  });
  assert.deepEqual(images.map((image) => image.visualFocus), subjects);
  const result = await reviewVerifiedSceneImageSet(images, {
    evidence: '白瓷砖房间里，柱子从水下伸出。',
    loadAsset: async () => ({ buffer: Buffer.from('fixture') }),
    reviewer: async (_, { shots }) => {
      assert.deepEqual(shots, subjects);
      return { valid: false, setIssues: [], images: [
        { index: 0, issues: ['未见柱体'], uncertain: false },
        { index: 1, issues: [], uncertain: false },
        { index: 2, issues: ['未见柱体'], uncertain: false },
      ] };
    },
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.rejected, [images[0], images[2]]);
});

test('无当前场景证据不取图，检测器故障上抛而非生成新图重试', async () => {
  let reads = 0;
  const loadAsset = async () => { reads++; return { buffer: Buffer.from('pixels') }; };
  assert.deepEqual(await verifyImageCandidates([{}], { loadAsset }), []);
  assert.equal(reads, 0);
  await assert.rejects(verifyImageCandidates([{}], { loadAsset, visualSpecs: [spec], qualityCheck: async () => {
    throw Object.assign(new Error('unavailable'), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
  } }), { code: 'IMAGE_DETECTOR_UNAVAILABLE' });
  await assert.rejects(verifyImageCandidates([{}], { loadAsset, visualSpecs: [spec], qualityCheck: async () => {
    throw Object.assign(new Error('local native evidence does not bind'), { code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID' });
  } }), { code: 'IMAGE_REVIEW_LABEL_EVIDENCE_INVALID' });
});

test('三镜头逐图通过后还需同场景联合审查，失败镜头按编号退回', async () => {
  const images = Array.from({ length: 3 }, (_, index) => ({ id: String(index), qualityVerified: true }));
  let calls = 0;
  const options = {
    evidence: '白色瓷砖和浅水池',
    loadAsset: async (image) => ({ buffer: Buffer.from(`pixels-${image.id}`) }),
    reviewer: async (buffers, { evidence }) => {
      calls++;
      assert.equal(buffers.length, 3);
      assert.equal(evidence, '白色瓷砖和浅水池');
      return { valid: false, setIssues: [], images: [
        { index: 0, issues: [], uncertain: false },
        { index: 1, issues: ['第二镜头出现无关街道'], uncertain: false },
        { index: 2, issues: [], uncertain: false },
      ] };
    },
  };
  assert.deepEqual((await reviewVerifiedSceneImageSet(images.slice(0, 2), options)).issues, ['incomplete_verified_set']);
  assert.equal(calls, 0);
  const result = await reviewVerifiedSceneImageSet(images, options);
  assert.equal(result.valid, false);
  assert.deepEqual(result.rejected, [images[1]]);
  assert.equal(calls, 1);
});

test('三图之间的连续性矛盾拒绝整组', async () => {
  const images = Array.from({ length: 3 }, (_, index) => ({ id: String(index), qualityVerified: true }));
  const result = await reviewVerifiedSceneImageSet(images, {
    evidence: '同一房间',
    loadAsset: async () => ({ buffer: Buffer.from('pixels') }),
    reviewer: async () => ({ valid: false, setIssues: ['光源方向不一致'], images: [] }),
  });
  assert.deepEqual(result.rejected, images);
});

test('联合复核中途本地原图取不到只保留原镜头，不当作可重生成的像素拒绝', async () => {
  const images = Array.from({ length: 3 }, (_, id) => ({ id, qualityVerified: true }));
  const options = { evidence: '白色瓷砖和浅水池', finalText: '该测试只复现原件访问故障。',
    loadAsset: async ({ id }) => id === 1 ? null : { buffer: Buffer.from(`pixels-${id}`) },
    reviewer: async () => assert.fail('no visual review before every original can be read') };
  await assert.rejects(reviewVerifiedSceneImageSet(images, options), { code: 'IMAGE_PIPELINE_INTERRUPTED', retryable: false });
  const replay = await reviewVerifiedSceneImageSet(images, { ...options, onlyReplay: true });
  assert.equal(replay.valid, false); assert.deepEqual(replay.issues, ['unavailable_pixels']);
});

test('仅三张与当前正文同契约且已重新验收的官方原图可走来源可信策略', () => {
  const images = Array.from({ length: 3 }, (_, index) => ({
    source: 'wiki', rawUrl: `https://backrooms-wiki-cn.wdfiles.com/local--files/level-test/${index}.jpg`,
    qualityVerified: true, qualityVersion: SCENE_IMAGE_QUALITY_VERSION,
    qualityScore: 85, semanticContractDigest: 'current-text-and-facts',
    visualReviewStatus: 'joint-reviewed',
  }));
  assert.equal(isTrustedOfficialSceneSet(images), true);
  assert.equal(isTrustedOfficialSceneSet(images.slice(0, 2)), false);
  assert.equal(isTrustedOfficialSceneSet([{ ...images[0], qualityVersion: 'old' }, ...images.slice(1)]), false);
  assert.equal(isTrustedOfficialSceneSet([{ ...images[0], semanticContractDigest: 'another-turn' }, ...images.slice(1)]), false);
  assert.equal(isTrustedOfficialSceneSet([{ ...images[0], source: 'generated' }, ...images.slice(1)]), false);
  assert.equal(isTrustedOfficialSceneSet(images.map((image) => ({ ...image, mode: 'source-itinerary' }))), false);
});

test('已完成行程三图不能被原地同场审核的可信标记再次放行', async () => {
  const images = Array.from({ length: 3 }, (_, index) => ({ id: String(index), mode: 'source-itinerary', qualityVerified: true }));
  const result = await reviewVerifiedSceneImageSet(images, {
    loadAsset: async () => { throw new Error('must not read as a stationary scene'); },
    reviewer: async () => { throw new Error('must not reuse stationary certificate'); },
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues, ['itinerary_requires_node_bound_reviewer']);
});
