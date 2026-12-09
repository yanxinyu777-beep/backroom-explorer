import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { detectMechanicalIssues, comprehensiveCheck, generateMechanicalReport } from '../server/cliche-detector.js';
import { buildSourceReviewRepairTask } from '../server/narrative/scene-generator.js';

test('绝对措辞计数不能判定真假或文学质量，仍保留可见编辑线索', () => {
  const result = detectMechanicalIssues('白光照到每一寸角落。我还没完全回过神。瓶子看似一模一样。没有任何回音，也没有半点把握。每一个念头都停在这里。');
  assert.equal(result.severity, 'none');
  assert.ok(!result.issues.some(issue => issue.type === 'absoluteWords'));
  const hint = result.editorialHints.find(issue => issue.type === 'absoluteWords');
  assert.ok(hint.count >= 6); assert.equal(hint.factualVerdict, false); assert.equal(hint.literaryVerdict, false);
  assert.match(generateMechanicalReport(result), /编辑参考/u);
});

test('真实v43稿不再单凭六个绝对词强迫全篇重写，准确程序问题仍交给局部编辑', async () => {
  const directory = new URL('../artifacts/gameplay-validation/located-illustrated-v43-20261107/', import.meta.url);
  const draft = JSON.parse(await readFile(new URL('005-draft_inspection.json', directory)));
  const card = JSON.parse(await readFile(new URL('001-scene_card.json', directory))).sceneCard;
  const clicheCheck = comprehensiveCheck(draft.narrative, card.levelSlug);
  assert.equal(clicheCheck.mechanical.severity, 'none');
  const task = buildSourceReviewRepairTask(card, { narrative: draft.narrative },
    { passed: false, qualityResult: draft.quality, clicheCheck });
  assert.ok(task.plan); assert.ok(task.plan.targets.includes(5));
  assert.match(task.user, /没有能填肚子的东西/u);
  assert.match(task.user, /unauthorized_relocation/u);
});

test('后台数值泄露仍是硬问题，不被绝对词的编辑属性降级', () => {
  const result = detectMechanicalIssues('体力条掉了十二点。每一寸、完全、没有任何、没有半点、一模一样、完全一致。');
  assert.equal(result.severity, 'high');
  assert.ok(result.issues.some(issue => issue.type === 'systemLanguageInProse'));
});
