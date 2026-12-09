import { loadEnvironment } from '../server/config.js';
import { completeJson } from '../server/glm.js';

loadEnvironment();
try {
  const result = await completeJson({
    system: '只返回合法 JSON。',
    user: '返回 {"ok":true}。',
    maxTokens: 100,
    temperature: 0.01,
    signal: AbortSignal.timeout(15000),
  });
  console.log(JSON.stringify({ passed: true, result }));
} catch (error) {
  console.error(JSON.stringify({
    passed: false,
    name: error?.name,
    code: error?.code,
    message: error?.message,
    cause: error?.cause?.code || error?.cause?.message,
  }));
  process.exitCode = 1;
}
