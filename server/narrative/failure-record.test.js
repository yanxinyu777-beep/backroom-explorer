import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { narrativeFailureRecord, persistNarrativeDiagnostic } from './failure-record.js';
import { inspectSparkResponseCompletion } from '../spark-response-completion.js';

test('诊断只保留授权字段，接写和替换均留下真实响应；不录入模型配置或凭据', () => {
  const value = narrativeFailureRecord({ levelSlug: 'level-0', actionText: '观察',
    sceneCard: { levelFacts: { allowedFacts: ['墙面泛黄。'] } }, scene: { narrative: '原稿。' },
    quality: { valid: false }, revisions: [],
    drafts: [{ additions: [{ index: 0, text: '真正的接写。' }] },
      { replacements: [{ index: 1, text: '真正的替换。' }] }],
    modelOptions: { apiPassword: 'must-not-be-recorded', headers: { Authorization: 'private' } },
  });
  assert.equal(value.drafts[0].additions[0].text, '真正的接写。');
  assert.equal(value.drafts[1].replacements[0].text, '真正的替换。');
  assert.doesNotMatch(JSON.stringify(value), /must-not-be-recorded|Authorization|modelOptions/u);
  assert.deepEqual(narrativeFailureRecord({}).drafts, []);
});

test('四稿诊断保留全部正文和真实审稿输出，未知否定不因只选正文schema丢失', () => {
  const raw = { issues: [], unknownNegative: { reason: '该图所述物件没有来源。' } };
  const value = narrativeFailureRecord({ drafts: Array.from({ length: 4 }, (_, index) => ({ narrative: `第${index + 1}稿。` })),
    reviewResponses: [{ attempt: 2, reviewStage: 'source-semantic', response: raw,
      termination: { finishReason: 'length', tokenLimitReached: true, apiPassword: 'never-log-this' } },
      { attempt: 4, reviewStage: 'source-semantic', response: { issues: [] } }],
    modelOptions: { apiPassword: 'never-log-this', headers: { Authorization: 'never-log-this' } },
  });
  assert.equal(value.drafts.length, 4); assert.equal(value.drafts[3].narrative, '第4稿。');
  assert.deepEqual(value.reviewResponses[0].response, raw);
  assert.notEqual(value.reviewResponses[0].response, raw);
  assert.deepEqual(value.reviewResponses[0].termination, { finishReason: 'length', tokenLimitReached: true });
  assert.doesNotMatch(JSON.stringify(value), /never-log-this|modelOptions|Authorization/u);
  assert.deepEqual(narrativeFailureRecord({}).reviewResponses, []);
  const unparsed = '{"issues":["' + '甲'.repeat(300) + '完整否定中段' + '乙'.repeat(300);
  const failed = narrativeFailureRecord({ reviewResponses: [{ attempt: 2, reviewStage: 'source-semantic',
    rawContent: unparsed, parseStatus: 'unparsed', termination: { finishReason: 'stop' } }] });
  assert.equal(failed.reviewResponses[0].rawContent, unparsed);
  assert.equal(failed.reviewResponses[0].response, null);
  assert.equal(failed.reviewResponses[0].parseStatus, 'unparsed');
});

test('下一次测试更新latest而不覆盖前次稿；档案达到上限也不删已有证据', async (t) => {
  const path = await mkdtemp(join(tmpdir(), 'backroom-diagnostic-test-'));
  const dir = pathToFileURL(`${path}/`);
  t.after(async () => {
    for (const name of await readdir(path)) await unlink(join(path, name));
    await rmdir(path);
  });
  const one = { slug: 'level-0', recordedAt: '2026-10-09T08:00:00.000Z', passed: false, rejectedNarrative: '第一次完整稿。' };
  const two = { ...one, rejectedNarrative: '第二次完整稿。' };
  const options = { targetDirectory: dir, maximumArchives: 2 };
  const a = await persistNarrativeDiagnostic(one, options);
  const b = await persistNarrativeDiagnostic(two, options);
  assert.notEqual(a.archiveName, b.archiveName);
  assert.equal(JSON.parse(await readFile(new URL(a.archiveName, dir), 'utf8')).rejectedNarrative, one.rejectedNarrative);
  assert.equal(JSON.parse(await readFile(new URL(b.archiveName, dir), 'utf8')).rejectedNarrative, two.rejectedNarrative);
  const [c] = await Promise.all([
    persistNarrativeDiagnostic({ ...two, rejectedNarrative: '第三次完整稿。' }, options),
    persistNarrativeDiagnostic({ ...two, rejectedNarrative: '第四次完整稿。' }, options),
  ]);
  assert.equal(c.archiveLimitReached, true);
  assert.equal((await readdir(path)).filter((name) => name.startsWith('replay-')).length, 2);
  assert.equal(JSON.parse(await readFile(new URL('latest-runtime-failure.json', dir), 'utf8')).rejectedNarrative, '第四次完整稿。');
  assert.equal(JSON.parse(await readFile(new URL(a.archiveName, dir), 'utf8')).rejectedNarrative, one.rejectedNarrative);
});

test('原生完成旁证保留真实unknown及安全结构，异常原生旁证亦可诊断但不授批准', () => {
  const frame = { code: 0, message: 'Success', sid: 'secret-provider-id',
    choices: [{ index: 0, message: { role: 'assistant', content: '{"issues":[]}' } }],
    usage: { prompt_tokens: 3076, completion_tokens: 6, total_tokens: 3082 } };
  const request = { url: 'https://spark-api-open.xf-yun.com/v1/chat/completions',
    stream: false, httpOk: true, httpStatus: 200, maxTokens: 3000 };
  const completed = inspectSparkResponseCompletion(frame, request);
  const incomplete = inspectSparkResponseCompletion(frame, { ...request, maxTokens: 6 });
  const value = narrativeFailureRecord({ reviewResponses: [completed, incomplete].map(completionEvidence => ({
    attempt: 2, reviewStage: 'source-semantic', response: { issues: [] },
    termination: { finishReason: 'unknown', completionEvidence, apiPassword: 'private-password' },
  })) });
  assert.equal(value.reviewResponses[0].termination.finishReason, 'unknown');
  assert.deepEqual(value.reviewResponses[0].termination.completionEvidence, completed);
  assert.equal(value.reviewResponses[1].termination.completionEvidence.complete, false);
  assert.equal(value.passed, false);
  assert.doesNotMatch(JSON.stringify(value), /secret-provider-id|private-password|apiPassword|headers/u);
  const bad = narrativeFailureRecord({ reviewResponses: [{ termination: {
    finishReason: 'stop', completionEvidence: { ...completed, apiPassword: 'private-password' },
  } }] });
  assert.equal(bad.reviewResponses[0].termination.completionEvidence, undefined);
});
