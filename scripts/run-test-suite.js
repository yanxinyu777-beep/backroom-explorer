import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { selectTestFiles } from './test-suite-selection.js';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const usage = 'Usage: node scripts/run-test-suite.js --public|--local-replays';

export function parseTestSuiteArguments(args) {
  if (args.length !== 1 || (args[0] !== '--public' && args[0] !== '--local-replays')) {
    throw new Error(usage);
  }
  return args[0].slice(2);
}

export function createTestExecution(mode, root = projectRoot) {
  return {
    command: process.execPath,
    args: ['--test', '--test-concurrency=2', ...selectTestFiles(mode, root)],
    options: {
      cwd: path.resolve(root),
      stdio: 'inherit',
    },
  };
}

function main() {
  let mode;
  try {
    mode = parseTestSuiteArguments(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  const execution = createTestExecution(mode);
  console.log(`Selected ${execution.args.length - 2} test files; mode: ${mode}.`);
  const result = spawnSync(execution.command, execution.args, execution.options);
  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
    return;
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return;
  }
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
