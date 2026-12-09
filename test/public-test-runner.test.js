import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createTestExecution,
  parseTestSuiteArguments,
} from '../scripts/run-test-suite.js';
import {
  discoverTestFiles,
  loadLocalReplayManifest,
  selectTestFiles,
} from '../scripts/test-suite-selection.js';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const discoveryDirectories = [
  'server',
  'server/domain',
  'server/adapters',
  'server/narrative',
  'server/images',
  'server/level',
  'test',
];
const originalTestScript = 'node --test --test-concurrency=2 server/*.test.js server/domain/*.test.js server/adapters/*.test.js server/narrative/*.test.js server/images/*.test.js server/level/*.test.js test/*.test.js';

function independentlyDiscoverTestFiles() {
  return discoveryDirectories
    .flatMap((directory) => readdirSync(path.join(projectRoot, directory), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.test.js'))
      .map((entry) => `${directory}/${entry.name}`))
    .sort();
}

test('discovery exactly matches the seven globs in the original npm test command', () => {
  const packageJson = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts.test, originalTestScript);
  assert.deepEqual(discoverTestFiles(projectRoot), independentlyDiscoverTestFiles());
});

test('discovery returns stable sorted POSIX relative paths', () => {
  const files = discoverTestFiles(projectRoot);
  assert.deepEqual(files, [...files].sort());
  for (const file of files) {
    assert.equal(path.posix.isAbsolute(file), false);
    assert.equal(file.includes('\\'), false);
    assert.equal(path.posix.normalize(file), file);
  }
});

test('local replay manifest preserves all 68 entries and their reason totals', () => {
  const manifest = loadLocalReplayManifest(projectRoot);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.files.length, 68);
  const artifactsCount = manifest.files.filter((entry) => entry.reasons.includes('artifacts')).length;
  const cacheCount = manifest.files.filter((entry) => entry.reasons.includes('cache')).length;
  const bothCount = manifest.files.filter((entry) => entry.reasons.includes('artifacts') && entry.reasons.includes('cache')).length;
  assert.equal(artifactsCount, 65);
  assert.equal(cacheCount, 6);
  assert.equal(bothCount, 3);
  for (const entry of manifest.files) {
    assert.equal(typeof entry.path, 'string');
    assert.ok(entry.reasons.length > 0);
    assert.equal(typeof entry.note, 'string');
    assert.ok(entry.note.length > 0);
  }
});

test('local replay manifest has no duplicates, traversal, missing files, or out-of-scope entries', () => {
  const manifest = loadLocalReplayManifest(projectRoot);
  const discovered = new Set(discoverTestFiles(projectRoot));
  const paths = manifest.files.map((entry) => entry.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const file of paths) {
    assert.equal(file.includes('\\'), false);
    assert.equal(path.posix.isAbsolute(file), false);
    assert.equal(path.posix.normalize(file), file);
    assert.equal(file.startsWith('../'), false);
    assert.equal(existsSync(path.join(projectRoot, ...file.split('/'))), true, `${file} must exist`);
    assert.equal(discovered.has(file), true, `${file} must be in the original test discovery scope`);
  }
});

test('public selection is exactly discovery minus the 68 local replay files', () => {
  const discovered = discoverTestFiles(projectRoot);
  const localReplays = new Set(loadLocalReplayManifest(projectRoot).files.map((entry) => entry.path));
  const expected = discovered.filter((file) => !localReplays.has(file));
  assert.deepEqual(selectTestFiles('public', projectRoot), expected);
  assert.equal(selectTestFiles('public', projectRoot).length, discovered.length - 68);
});

test('local-replays selection contains exactly the 68 manifest files in stable order', () => {
  const expected = loadLocalReplayManifest(projectRoot).files.map((entry) => entry.path).sort();
  const selected = selectTestFiles('local-replays', projectRoot);
  assert.deepEqual(selected, expected);
  assert.equal(selected.length, 68);
});

test('selection rejects unknown modes', () => {
  assert.throws(() => selectTestFiles('all', projectRoot), /Unknown test suite mode/);
});

test('CLI accepts exactly one public or local-replays flag', () => {
  assert.equal(parseTestSuiteArguments(['--public']), 'public');
  assert.equal(parseTestSuiteArguments(['--local-replays']), 'local-replays');
  for (const args of [[], ['--all'], ['--public', '--local-replays'], ['--help']]) {
    assert.throws(() => parseTestSuiteArguments(args), /Usage:/);
  }
});

test('public CLI execution uses the current Node, explicit test flags, project cwd, and inherited stdio', () => {
  const execution = createTestExecution('public', projectRoot);
  assert.equal(execution.command, process.execPath);
  assert.deepEqual(execution.args, [
    '--test',
    '--test-concurrency=2',
    ...selectTestFiles('public', projectRoot),
  ]);
  assert.deepEqual(execution.options, {
    cwd: path.resolve(projectRoot),
    stdio: 'inherit',
  });
});

test('local-replays CLI execution passes exactly the 68 selected files', () => {
  const execution = createTestExecution('local-replays', projectRoot);
  assert.deepEqual(execution.args.slice(2), selectTestFiles('local-replays', projectRoot));
  assert.equal(execution.args.length, 70);
});
