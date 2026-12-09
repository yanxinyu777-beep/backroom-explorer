import { lookup } from 'node:dns/promises';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { fetchRemoteImage } from '../server/images.js';

// Public retrieval only: no text, image-generation or vision-model requests.
// A source team's manifest may provide other stable public image URLs. Never
// print query strings, signed locations, API keys or proxy values.
const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const manifestPath = flag('manifest');
const entries = manifestPath
  ? JSON.parse(await readFile(path.resolve(manifestPath), 'utf8'))
  : [1, 2, 3, 4].map((number) => ({ level: 'level-37',
    url: `https://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-${number}.jpg` }));
if (!Array.isArray(entries) || entries.some((entry) => typeof entry?.url !== 'string')) throw new Error('image_transfer_manifest_invalid');
const reportPath = path.resolve(flag('output') || 'artifacts/image-validation/2026-10-07-official-transfer.json');
const timeoutMs = Math.min(15000, Math.max(1000, Number(flag('timeout')) || 8000));
const hosts = [...new Set(entries.map((entry) => new URL(entry.url).hostname))];
const dns = [];
for (const host of hosts) {
  try { dns.push({ host, addresses: await lookup(host, { all: true }) }); }
  catch (error) { dns.push({ host, code: String(error?.code || '').replace(/[^a-z0-9_-]/giu, '').slice(0, 64) }); }
}
const results = [];
for (const entry of entries) {
  const url = new URL(entry.url);
  const start = performance.now();
  // Filename/path are omitted when the input is signed. Host and a one-way
  // URL identifier remain enough to compare failures without exposing tokens.
  const record = { level: entry.level || '', host: url.hostname, protocol: url.protocol,
    filename: url.search ? '[query-redacted]' : path.posix.basename(url.pathname),
    urlDigest: crypto.createHash('sha256').update(entry.url).digest('hex') };
  try {
    const image = await fetchRemoteImage(entry.url, timeoutMs, 1);
    const meta = await sharp(image.buffer, { failOn: 'error' }).metadata();
    results.push({ ...record, transferComplete: true, ms: Math.round(performance.now() - start),
      storage: image.transfer?.cache || 'memory-or-network', bytes: image.buffer.length,
      format: meta.format, width: meta.width, height: meta.height,
      sha256: crypto.createHash('sha256').update(image.buffer).digest('hex'),
      meetsSizeFloor: meta.width >= 1024 && meta.height >= 932,
      semanticApproved: false, licenseApproved: false });
  } catch (error) {
    results.push({ ...record, transferComplete: false, ms: Math.round(performance.now() - start),
      error: /^[a-z0-9_ -]{1,120}$/iu.test(error?.message || '') ? error.message : 'image_transfer_failed',
      ...error?.transfer });
  }
}
const report = { reportedDate: flag('date') || '2026-10-07', measuredAt: new Date().toISOString(),
  node: process.version, proxyEnvironmentPresent: Object.fromEntries(
    ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY'].map((name) => [name, Boolean(process.env[name])])),
  modelHttpCalls: { text: 0, generation: 0, vision: 0 }, dns, results,
  transferSuccesses: results.filter((item) => item.transferComplete).length,
  approvedSceneImages: 0 };
await mkdir(path.dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
if (results.some((item) => !item.transferComplete)) process.exitCode = 1;
