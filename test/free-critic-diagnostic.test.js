import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, access } from 'node:fs/promises';
import crypto from 'node:crypto';

const exec = promisify(execFile);
const root = new URL('../', import.meta.url);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const protectedPaths = ['.cache/generation-ledger.json', '.cache/story-memory.json',
  'artifacts/text-validation/reviewed-four-drafts-v40-20261026/once.json',
  'artifacts/text-validation/reviewed-four-drafts-v40-20261026/result.json'];
const snapshot = () => Promise.all(protectedPaths.map(async file => hash(await readFile(new URL(file, root)))));

test('free critic diagnostic defaults to zero HTTP and leaves closed operations/player records unchanged', async () => {
  const before = await snapshot();
  const { stdout } = await exec(process.execPath, ['scripts/compare-free-critic-once.js'], { cwd: root });
  const result = JSON.parse(stdout.trim());
  assert.equal(result.modelHttp, 0);
  assert.equal(result.diagnosticOnly, true);
  assert.equal(result.grantsQualityApproval, false);
  assert.equal(result.model, 'glm-4.1v-thinking-flash');
  assert.deepEqual(result.limits, { textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0,
    textMs: 270000, totalMs: 420000 });
  assert.deepEqual(await snapshot(), before);
  // This does not require the later live case to remain absent forever.
  // The default invocation must not create any new timestamped operation.
});

test('free critic diagnostic refuses arbitrary cases, increased allowances or ambiguous live flags', async () => {
  const before = await snapshot();
  for (const args of [['--live'], ['--live', '--diagnostic=random-case'],
    ['--max-http=2'], ['--live', '--live']]) {
    await assert.rejects(exec(process.execPath, ['scripts/compare-free-critic-once.js', ...args], { cwd: root }));
  }
  assert.deepEqual(await snapshot(), before);
  await access(new URL(protectedPaths[2], root));
});

test('Nov10 contrast fixes the entire real 688 Han/53 source packet, one free request in 45 seconds, and grants no approval', async () => {
  const before = await snapshot();
  const { stdout } = await exec(process.execPath, ['scripts/compare-free-critic-once.js',
    '--diagnostic=free-glm-critic-v47-20261110'], { cwd: root });
  const result = JSON.parse(stdout.trim());
  assert.equal(result.modelHttp, 0); assert.equal(result.levelSlug, 'level-603');
  assert.equal(result.sourceCount, 53);
  assert.equal(result.packetSha256, '7a72f9bfc079430f70d8903744fdcc21484b4f6219e07348c63729686c11681a');
  assert.deepEqual(result.limits, { textCalls: 1, textHttp: 1, imageHttp: 0, visionHttp: 0,
    textMs: 45000, totalMs: 45000 });
  assert.equal(result.grantsQualityApproval, false);
  assert.deepEqual(await snapshot(), before);
});
