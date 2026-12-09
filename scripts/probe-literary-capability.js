// Explicitly opt-in one-request probe. It never edits production state.
import { loadEnvironment } from '../server/config.js';
import { completeJson } from '../server/glm.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

loadEnvironment();
process.env.SPARK_RETRY_MAX = '0';
const sourceFile = process.argv[2];
if (!sourceFile) throw new Error('Expected safe text-validation artifact path');
const source = JSON.parse(await readFile(sourceFile, 'utf8'));
const facts = source.developmentFacts;
if (!Array.isArray(facts) || facts.length !== 8) throw new Error('Expected eight grounded facts');
const memory = '公司茶水间里，饮水机迟钝地加热，玻璃杯壁慢慢凝起水汽。红灯迟迟不肯变绿，隔壁同事抱怨加班，我只盼接满水就回到工位。';
const system = '你是中文生存冒险小说作者。用人物眼中的具体现场和真实念头写故事，返回JSON。';
const user = `写一段约650至850个汉字的小说正文，第一人称“我”，自然分段。人物想找一条能辨认的去路，眼前的洁净暂时让他安心，但他还无法确认安全。让观察的每个新细节牵动这个矛盾，短句落在要紧处，长句容纳连续感受。像人在经历一个当下，不像资料介绍。
玩家行动：${source.actionText}。本回合只观察，人物位置沿用前情，具体下一步留给玩家。建筑保持原状。
来源事实：
${facts.map((fact) => `- ${fact}`).join('\n')}
这些事实界定世界；未知保留为未知。只用来源已有的物品与空间，心中推测与现场事实分清楚。
现实记忆素材：${memory}写一个短暂的现实记忆，与眼前现场自然相照；此人的过去以给定素材为限。
返回 {"paragraphs":["正文自然段", "正文自然段"]}，段数由叙事需要决定。`;
let requests = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  requests += 1;
  if (requests > 1) throw new Error('Probe request limit exceeded');
  return realFetch(...args);
};
const started = performance.now();
let result;
try {
  const response = await completeJson({ system, user, maxTokens: 3000,
    temperature: 0.75, signal: AbortSignal.timeout(65000) });
  const narrative = Array.isArray(response?.paragraphs) ? response.paragraphs.join('\n\n') : String(response?.narrative ?? '');
  result = { completed: true, response, narrative, han: narrative.match(/\p{Script=Han}/gu)?.length ?? 0 };
} catch (error) {
  result = { completed: false, errorType: error.name || 'Error' };
} finally {
  globalThis.fetch = realFetch;
}
const artifact = path.resolve('artifacts/text-validation', `${new Date().toISOString().replace(/[:.]/gu, '-')}-level-37-capability-probe.json`);
await mkdir(path.dirname(artifact), { recursive: true });
await writeFile(artifact, JSON.stringify({ kind: 'single-request-literary-capability-probe',
  provider: 'Spark Ultra-32K', model: '4.0Ultra', sourceFile, requests,
  elapsedMs: Math.round(performance.now() - started), settings: { maxTokens: 3000, temperature: 0.75 },
  prompt: { system, user }, developmentFacts: facts, memory, ...result,
  acceptance: 'not a production acceptance; human review required',
}, null, 2), 'utf8');
console.log(JSON.stringify({ artifact, requests, completed: result.completed, han: result.han }));
