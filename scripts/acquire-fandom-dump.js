import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, stat, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { streamMediaWikiDump } from '../server/mediawiki-dump.js';

const execute = promisify(execFile);
const DUMP_URL = 'https://s3.amazonaws.com/wikia_xml_dumps/z/zh/zhbackrooms_pages_current.xml.7z';
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_XML_BYTES = 768 * 1024 * 1024;
const directory = path.resolve('.cache/source-dumps');
const reportDir = path.resolve('artifacts/source-validation');
await mkdir(directory, { recursive: true }); await mkdir(reportDir, { recursive: true });
const archivePath = path.join(directory, 'zhbackrooms-pages-current.xml.7z');
const xmlPath = path.join(directory, 'zhbackrooms-pages-current.xml');
const provenancePath = path.join(directory, 'zhbackrooms-provenance.json');
const downloadManifestPath = path.join(directory, 'zhbackrooms-download.json');
const report = { startedAt: new Date().toISOString(), sourceId: 'fandom-zh', url: DUMP_URL, modelCalls: 0, imageGenerationCalls: 0 };
const artifact = path.join(reportDir, `${report.startedAt.replace(/[:.]/gu, '-')}-fandom-dump-acquisition.json`);
const sevenZip = process.env.BACKROOM_DUMP_7ZIP || 'C:/Program Files/7-Zip/7z.exe';
const old = await readFile(provenancePath, 'utf8').then(JSON.parse)
  .catch(() => readFile(downloadManifestPath, 'utf8').then(JSON.parse).catch(() => null));
if (!(await stat(archivePath).catch(() => null)) || process.argv.includes('--refresh')) {
  if (process.argv.includes('--offline')) throw new Error('dump_offline_archive_missing_or_refresh');
  const response = await fetch(DUMP_URL, { signal: AbortSignal.timeout(120000) });
  if (!response.ok || response.url !== DUMP_URL) throw new Error(`dump_download_http_${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (!Number.isSafeInteger(declared) || declared < 6 || declared > MAX_ARCHIVE_BYTES) throw new Error('dump_archive_declared_size_invalid');
  const temporaryPath = `${archivePath}.part`;
  const handle = await open(temporaryPath, 'w');
  let size = 0; const hash = createHash('sha256'); let nextProgress = Date.now();
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_ARCHIVE_BYTES) throw new Error('dump_archive_size_limit');
      hash.update(chunk); await handle.writeFile(chunk);
      if (Date.now() > nextProgress) { console.log(JSON.stringify({ stage: 'download', bytes: size, total: declared })); nextProgress = Date.now() + 5000; }
    }
  } finally { await handle.close(); }
  if (size !== declared) throw new Error('dump_archive_incomplete');
  const signature = await open(temporaryPath, 'r'); const bytes = Buffer.alloc(6);
  try { await signature.read(bytes, 0, 6, 0); } finally { await signature.close(); }
  if (bytes.toString('hex') !== '377abcaf271c') throw new Error('dump_archive_bad_signature');
  report.download = { bytes: size, sha256: hash.digest('hex'), lastModified: response.headers.get('last-modified'), fetchedAt: new Date().toISOString() };
  await rename(temporaryPath, archivePath);
} else {
  const hash = createHash('sha256'); for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
  const digest = hash.digest('hex');
  if (old?.download?.sha256 && old.download.sha256 !== digest) throw new Error('dump_cached_archive_hash_mismatch');
  if (!old?.download?.sha256) {
    if (process.argv.includes('--offline')) throw new Error('dump_offline_archive_manifest_missing');
    const head = await fetch(DUMP_URL, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
    const local = await stat(archivePath);
    if (!head.ok || Number(head.headers.get('content-length')) !== local.size || local.size > MAX_ARCHIVE_BYTES) throw new Error('dump_unmanifested_archive_mismatch');
    report.download = { bytes: local.size, sha256: digest, lastModified: head.headers.get('last-modified'), recoveredManifest: true, reused: true };
  } else report.download = { ...old.download, reused: true };
}
await writeFile(downloadManifestPath, JSON.stringify({ url: DUMP_URL, download: report.download }, null, 2));

const listing = await execute(sevenZip, ['l', '-slt', archivePath], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
const files = listing.stdout.split(/-{10,}\r?\n/u).at(-1).split(/\r?\n\r?\n/u).map((block) => {
  const values = Object.fromEntries(block.split(/\r?\n/u).filter((line) => line.includes(' = ')).map((line) => line.split(/ = (.*)/u).slice(0, 2)));
  return { name: values.Path, size: Number(values.Size), attributes: values.Attributes };
}).filter((file) => file.name);
if (files.length !== 1 || !/^[\w.-]+\.xml$/iu.test(files[0].name) || !Number.isSafeInteger(files[0].size)
  || files[0].size <= 0 || files[0].size > MAX_XML_BYTES) throw new Error('dump_archive_unsafe_contents');
await execute(sevenZip, ['t', archivePath], { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 });
report.archiveVerified = true; report.xmlExpectedBytes = files[0].size;
console.log(JSON.stringify({ stage: 'archive-verified', ...report.download, xmlBytes: files[0].size }));
let cachedXmlValid = false;
if (report.download.reused && old?.xmlSha256 && (await stat(xmlPath).catch(() => null))?.size === files[0].size) {
  const xmlHash = createHash('sha256');
  for await (const chunk of createReadStream(xmlPath)) xmlHash.update(chunk);
  cachedXmlValid = xmlHash.digest('hex') === old.xmlSha256;
}
// CRC-valid compressed data is the authority. A missing/mismatched XML hash
// triggers local re-extraction, never trusting an unverified cached XML.
if (!cachedXmlValid) {
  const child = spawn(sevenZip, ['e', '-so', archivePath, files[0].name], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const completion = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`dump_extract_exit_${code}`))); });
  completion.catch(() => {});
  child.stderr.resume();
  const tempXml = `${xmlPath}.part`; const handle = await open(tempXml, 'w'); let size = 0;
  const timer = setTimeout(() => child.kill(), 120000);
  try { for await (const chunk of child.stdout) { size += chunk.length; if (size > MAX_XML_BYTES) throw new Error('dump_xml_size_limit'); await handle.writeFile(chunk); } await completion; }
  catch (error) { child.kill(); throw error; }
  finally { clearTimeout(timer); await handle.close(); }
  if (size !== files[0].size) throw new Error('dump_xml_extraction_incomplete');
  await rename(tempXml, xmlPath);
}
report.pages = 0; report.namespaces = {}; report.rawChars = 0;
const xmlHash = createHash('sha256');
async function* hashedXml() { for await (const chunk of createReadStream(xmlPath)) { xmlHash.update(chunk); yield chunk; } }
for await (const row of streamMediaWikiDump(hashedXml())) {
  if (row.type === 'siteinfo') { report.siteInfo = row.siteInfo; console.log(JSON.stringify({ stage: 'source-identity-verified', site: row.siteInfo })); }
  else { report.pages += 1; report.namespaces[row.page.namespace] = (report.namespaces[row.page.namespace] || 0) + 1; report.rawChars += row.page.text.length; }
}
report.xmlSha256 = xmlHash.digest('hex');
report.offline = process.argv.includes('--offline');
report.finishedAt = new Date().toISOString(); report.archivePath = archivePath; report.xmlPath = xmlPath;
await writeFile(provenancePath, JSON.stringify(report, null, 2));
await writeFile(artifact, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ stage: 'complete', artifact, pages: report.pages, rawChars: report.rawChars, xmlPath }));
