import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { primarySourceContentHash } from '../../server/primary-source-archive.js';

// Fixed real source corpus. Never reads a mutable cache or calls the network.
let loaded;
export async function readPrimarySourceFixture() {
  loaded ||= (async () => {
    const bytes = await readFile(new URL('./primary-source-audit-v1.json', import.meta.url));
    const manifest = JSON.parse(await readFile(new URL('./primary-source-audit-v1.manifest.json', import.meta.url), 'utf8'));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.sha256, 'fixed source corpus digest');
    const data = JSON.parse(bytes);
    assert.equal(data.version, 'fixed-real-primary-source-audit-v1');
    assert.equal(data.entries.length, 200);
    assert.equal(new Set(data.entries.map(({ level }) => level.slug)).size, 200);
    const targets = JSON.parse(await readFile(new URL('./primary-source-targets.json', import.meta.url), 'utf8'));
    for (const slug of targets.required) assert.ok(data.entries.some(({ level }) => level.slug === slug), `real fixture missing ${slug}`);
    for (const item of data.entries) assert.equal(primarySourceContentHash(item.level), item.sourceHash, item.level.slug);
    return data;
  })();
  return JSON.parse(JSON.stringify(await loaded));
}
