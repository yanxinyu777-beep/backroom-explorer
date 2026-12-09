import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function discoverTestFiles(root = projectRoot) {
  return discoveryDirectories
    .flatMap((directory) => readdirSync(path.join(root, directory), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.test.js'))
      .map((entry) => `${directory}/${entry.name}`))
    .sort();
}

export function loadLocalReplayManifest(root = projectRoot) {
  const manifestPath = path.join(root, 'test', 'local-replay-tests.json');
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

export function selectTestFiles(mode, root = projectRoot) {
  if (mode !== 'public' && mode !== 'local-replays') {
    throw new Error(`Unknown test suite mode: ${mode}`);
  }

  const localReplays = new Set(
    loadLocalReplayManifest(root).files.map((entry) => entry.path),
  );
  const includeLocalReplays = mode === 'local-replays';
  return discoverTestFiles(root)
    .filter((file) => localReplays.has(file) === includeLocalReplays);
}
