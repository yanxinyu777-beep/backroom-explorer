// Actual local pixel replay only. No generation/vision HTTP or source writes.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { detectImageText } from '../server/images/native-text-detector.js';
import { loadLevel37DevelopmentRouteCatalog } from '../server/images/source-route-catalog.js';
const catalog = await loadLevel37DevelopmentRouteCatalog();
const probe = JSON.parse(await readFile('artifacts/image-validation/2026-10-09T02-14-22-834Z-stationary-generation-probe.json', 'utf8'));
const rows = [
  ...probe.candidates.map((image) => ({ id: image.id, expectedWatermark: true,
    load: () => readFile(`.cache/cogview/${image.id}.img`) })),
  ...catalog.frames.map((frame) => ({ id: frame.frameId, expectedWatermark: false,
    load: async () => frame.assetBuffer })),
];
const report = { clientDate: '2026-10-09', scope: 'real-original-ocr-replay', modelHttpCalls: 0, items: [] };
for (const row of rows) {
  const bytes = await row.load(); const before = crypto.createHash('sha256').update(bytes).digest('hex');
  let result; let error;
  try { result = await detectImageText(bytes); } catch (caught) { error = { code: caught.code, reason: caught.reason }; }
  const preserved = before === crypto.createHash('sha256').update(bytes).digest('hex');
  report.items.push({ id: row.id, assetHash: before, expectedWatermark: row.expectedWatermark,
    passed: Boolean(result && result.watermarkDetected === row.expectedWatermark && preserved),
    pixelsPreserved: preserved, result, error });
  console.log(JSON.stringify({ id: row.id, passed: report.items.at(-1).passed, detectedWatermark: result?.watermarkDetected,
    available: result?.available, error, watermarkText: result?.watermarkLines?.map(({ text }) => text) }));
}
report.passed = report.items.every(({ passed }) => passed);
const output = 'artifacts/image-validation/2026-10-09-native-ocr-real-replay.json';
await mkdir('artifacts/image-validation', { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ output, passed: report.passed, checked: report.items.length, modelHttpCalls: 0 }));
if (!report.passed) process.exitCode = 1;
