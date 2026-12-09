// Exactly one explicit, free-model provider diagnostic. Synthetic pixels,
// no game state, source/user files, text generation or image-generation API.
import { mkdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { loadEnvironment } from '../server/config.js';
import { VISUAL_REVIEW_MODEL } from '../server/images/scene-visual-review.js';
import { createVisualProviderRequest } from '../server/images/visual-provider-request.js';
import { createProviderCooldown } from '../server/images/provider-cooldown.js';
import { GenerationBudget, GENERATION_LIMITS, withGenerationBudget } from '../server/generation-budget.js';

if (!process.argv.includes('--live')) { console.log('Offline by default. Explicit --live enables one free vision HTTP.'); process.exit(0); }
const modelArg = process.argv.find((arg) => arg.startsWith('--model='))?.slice(8);
const probeModel = modelArg ?? VISUAL_REVIEW_MODEL;
if (process.argv.some((arg, index) => index > 1 && arg !== '--live' && !/^--model=glm-4\.(?:6v-flash|1v-thinking-flash)$/u.test(arg))) throw new Error('UNSUPPORTED_DIAGNOSTIC_OPTION');
if (!['glm-4.6v-flash', 'glm-4.1v-thinking-flash'].includes(probeModel)) throw new Error('FREE_VISUAL_MODEL_POLICY_CHANGED');
loadEnvironment();
const key = process.env.BIGMODEL_API_KEY;
if (!key) throw new Error('VISUAL_PROVIDER_CREDENTIAL_MISSING');
const buffers = await Promise.all(['#dddddd', '#bbddff', '#bbffdd'].map((background) =>
  sharp({ create: { width: 512, height: 512, channels: 3, background } }).png().toBuffer()));
const budget = new GenerationBudget({ limits: { ...GENERATION_LIMITS, visionHttp: 1, totalMs: 60000 } });
const request = createVisualProviderRequest({ endpoint: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  apiKey: key, cooldown: createProviderCooldown(), timeoutMs: 45000 });
const report = { clientDate: '2026-10-10', scope: 'one-independent-provider-protocol-diagnostic',
  model: probeModel, syntheticImages: 3, userGameStateReadOrChanged: false,
  originalPlayerLedgerChanged: false, textCalls: 0, imageGenerationCalls: 0 };
try {
  const payload = await withGenerationBudget(budget, () => request({ model: probeModel,
    ...(probeModel === 'glm-4.6v-flash' ? { thinking: { type: 'disabled' } } : {}), temperature: 0.1, max_tokens: 512,
    messages: [{ role: 'system', content: '检查调用是否接收到图片，只返回一个JSON对象。' },
      { role: 'user', content: [ ...buffers.map((buffer) => ({ type: 'image_url', image_url: { url: buffer.toString('base64') } })),
        { type: 'text', text: '这是接口诊断，不是图片质量审批。返回 {"image_received_count":实际收到的图片数量}。' } ] }],
  }));
  const content = payload?.choices?.[0]?.message?.content;
  report.completedResponse = typeof content === 'string' && content.trim().length > 0;
  report.responseCharacters = typeof content === 'string' ? content.length : 0;
  report.reasoningCharacters = typeof payload?.choices?.[0]?.message?.reasoning_content === 'string'
    ? payload.choices[0].message.reasoning_content.length : 0;
  report.returnedModel = payload?.model;
} catch (error) {
  report.error = { code: error.code, status: error.status, providerCode: error.providerCode,
    reason: error.reason, retryable: error.retryable, transportRetries: error.transportRetries };
}
report.budget = budget.snapshot();
const output = `artifacts/image-validation/2026-10-10-visual-provider-${probeModel}-probe.json`;
await mkdir('artifacts/image-validation', { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, ...report }));
if (!report.completedResponse) process.exitCode = 1;
