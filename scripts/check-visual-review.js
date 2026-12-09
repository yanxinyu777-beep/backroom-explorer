import { loadEnvironment } from '../server/config.js';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GenerationBudget, withGenerationBudget } from '../server/generation-budget.js';
import { reviewSceneImageSet } from '../server/images/scene-visual-review.js';
loadEnvironment();
const positive = process.argv.includes('--positive');
const ids = positive ? ['73ca4a45cecee9929813fe6aa7aac10765583423']
  : ['0d5785c8a41da856e2078282f45aa6f9435b329d', 'e6a4adcc31c2c34611b73b2179f9f61b9365d406', '814c6e0d55d96da95a02361269a9e57c2163dfad'];
// Manually inspected, deliberately narrow alignment fixture. This is not a
// claim that the underlying image satisfies every game quality criterion.
const evidence = positive
  ? '一条狭窄的空走廊，青蓝色冷光，瓷砖墙面老旧斑驳。两侧有海报和外露管线，顶部有连续灯带，尽头有一扇闭合的门。没有人，也没有收银区设备。'
  : '这里是一家比普通便利店大得多的商店。当前位置是入口处的收银门厅，其中只有一台自动售货机、一台收银机、一台手持扫描器。所有物件表面都有条形码。设备尚未使用，现场没有人。三张图是同一门厅的全景、细节、连续视角。';
const buffers = await Promise.all(ids.map((id) => readFile(path.resolve('.cache/cogview', `${id}.img`))));
const budget = new GenerationBudget();
let result;
try {
  result = await withGenerationBudget(budget, () => reviewSceneImageSet(buffers, {
    evidence,
    signal: AbortSignal.timeout(50000),
  }));
} catch (error) { result = { error: error.code || error.name, status: error.status, providerCode: error.providerCode, reason: error.reason, reviewOutput: error.reviewOutput }; }
const dir = path.resolve('artifacts/image-validation');
await mkdir(dir, { recursive: true });
const artifact = path.join(dir, `${new Date().toISOString().replace(/[:.]/gu, '-')}-visual-review.json`);
await writeFile(artifact, JSON.stringify({ ids, expectedValid: positive, evidence, result, budget: budget.snapshot() }, null, 2));
console.log(JSON.stringify({ artifact, result, budget: budget.snapshot() }, null, 2));
