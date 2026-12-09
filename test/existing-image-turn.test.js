import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const script = 'scripts/check-existing-image-turn.js';
const invoke = (...args) => run(process.execPath, args, { cwd: root, timeout: 30000, windowsHide: true });

test('真实 C-868 原件与旧正文精确绑定；闭账生产路径只读拒绝，未取走或补造任何批准', async () => {
  const { stdout } = await invoke('--permission', '--allow-fs-read=.', '--allow-addons', '--no-warnings', script);
  const result = JSON.parse(stdout);
  assert.equal(result.scope, 'fixed-historical-C868-production-replay-negative-only');
  assert.equal(result.originalImageCount, 3);
  assert.deepEqual(result.images.map(({ slot }) => slot), [0, 1, 2]);
  assert.equal(new Set(result.images.map(({ sha256 }) => sha256)).size, 3);
  for (const { width, height, independentNegativeNote } of result.images) {
    assert.deepEqual([width, height], [1024, 1024]);
    assert.ok(independentNegativeNote);
  }
  assert.equal(result.currentTextApproval, false);
  assert.equal(result.finalImageApproval, false);
  assert.equal(result.didRunNativeOrVisionReview, false);
  assert.equal(result.stoppedAt, 'original-total-deadline');
  assert.equal(result.replayCalls, 1);
  assert.deepEqual(result.effects, { network: 0, writes: 0, newWork: 0, environment: 0 });
  assert.equal(result.immutableEvidenceUnchanged, true);
});

test('历史原件回放不接受 live/续费参数，也不能在可写进程中执行', async () => {
  await assert.rejects(invoke(script, '--live'), /EXISTING_IMAGE_TURN_OFFLINE_ONLY/u);
  await assert.rejects(invoke(script), /EXISTING_IMAGE_TURN_READ_ONLY_PERMISSION_REQUIRED/u);
  await assert.rejects(invoke('--permission', '--allow-fs-read=.', '--allow-fs-write=.cache', '--allow-addons', '--no-warnings', script),
    /EXISTING_IMAGE_TURN_READ_ONLY_PERMISSION_REQUIRED/u);
});
