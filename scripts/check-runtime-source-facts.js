import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const base = 'http://localhost:3001';
const sha = b => createHash('sha256').update(b).digest('hex');
const clean = s => String(s || '').replace(/\s+/gu, ' ').trim();
const report = { at: new Date().toISOString(), base, generationActions: 0, levels: [], originalArchiveWrites: 0 };
for (const key of ['level-c-770', 'level-c-1235']) {
  const pointer = JSON.parse(await readFile(`data/primary-source-archive-v1/${key}/current.json`, 'utf8'));
  const file = `data/primary-source-archive-v1/${key}/${pointer.sourceHash}.json`;
  const originalBytes = await readFile(file); const archive = JSON.parse(originalBytes);
  const response = await fetch(`${base}/api/levels/${key}`); assert.equal(response.status, 200);
  const { level } = await response.json(); const knowledge = level.facts.sourceKnowledge;
  assert.equal(level.levelIntroContractVersion, 17); assert.ok(knowledge);
  const receipts = [...knowledge.resources, ...knowledge.exits];
  for (const receipt of receipts) {
    const original = archive.level.loreSource.entries[receipt.sourceRef.entryIndex];
    assert.equal(receipt.role, 'source-knowledge-not-current');
    assert.equal(receipt.sourceRef.url, archive.level.loreSource.url);
    assert.equal(clean(receipt.evidence), clean(original.text));
    assert.ok(clean(original.text).includes(clean(receipt.text)));
  }
  if (key === 'level-c-770') {
    assert.equal(level.survivalDifficulty, 'Class 0'); assert.ok(level.entities.includes('小黄鸭'));
    assert.ok(!level.sourceContract.pathObjects.includes('走廊'));
    assert.equal(knowledge.resources.length, 2); assert.equal(knowledge.exits.length, 5);
  } else {
    const names = level.sourceContract.operableObjects;
    for (const valid of ['石桥', '木制廊桥', '铜板']) assert.ok(names.includes(valid));
    for (const invalid of ['座石桥', '间架设木制廊桥', '壁覆铜板', '七塔塔']) assert.ok(!names.includes(invalid));
  }
  assert.equal(sha(await readFile(file)), sha(originalBytes));
  report.levels.push({ key, survivalDifficulty: level.survivalDifficulty, introVersion: level.levelIntroContractVersion,
    sourceContractVersion: level.sourceContract.version, archiveHash: pointer.sourceHash,
    resources: knowledge.resources.length, exits: knowledge.exits.length, receiptsMatched: receipts.length,
    pathObjects: level.sourceContract.pathObjects, cacheState: level.cacheState, archiveUnchanged: true });
}
const output = `artifacts/source-validation/${new Date().toISOString().replace(/[:.]/gu, '-')}-runtime-source-live.json`;
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, output }));
