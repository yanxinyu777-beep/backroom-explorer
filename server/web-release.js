import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const webRoot = fileURLToPath(new URL('../', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
function files(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), name + '/') : entry.isFile() ? [name] : [];
  }).sort();
}
export function webSourceId(root = webRoot) {
  const inputs = ['index.html', 'package.json', 'package-lock.json', 'vite.config.js', 'server/web-release.js',
    ...files(path.join(root, 'src'), 'src/')];
  return sha(JSON.stringify(inputs.sort().map(name => [name, sha(readFileSync(path.join(root, name)))])));
}
export function runtimeSourceId(root = webRoot) {
  const inputs=['package.json','package-lock.json',...files(path.join(root,'src'),'src/'),
    ...files(path.join(root,'server'),'server/').filter(n=>/\.(?:js|ps1)$/u.test(n) && !n.endsWith('.test.js'))];
  return sha(JSON.stringify(inputs.sort().map(n=>[n,sha(readFileSync(path.join(root,n)))])));
}
function bundleInfo(dist) {
  const html = readFileSync(path.join(dist, 'index.html'),'utf8');
  const entry = html.match(/<script\b[^>]*\bsrc="\/(assets\/[\w.-]+\.js)"/u)?.[1];
  if (!entry) throw Error('missing entry');
  const names = ['index.html', ...files(path.join(dist, 'assets'), 'assets/')];
  if (!names.includes(entry)) throw Error('missing executable');
  for (const m of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/gu)) if (!names.includes(m[1])) throw Error('missing asset');
  return { entry, bundle: sha(JSON.stringify(names.map(n => [n,sha(readFileSync(path.join(dist,n)))]))) };
}
export function writeWebRelease(root = webRoot, dist = path.join(root, 'dist')) {
  const release = { version:1, source:webSourceId(root), ...bundleInfo(dist) };
  writeFileSync(path.join(dist,'web-release.json'),JSON.stringify(release));
  return release;
}
export function checkWebRelease(root = webRoot, dist = path.join(root, 'dist')) {
  try {
    const declared = JSON.parse(readFileSync(path.join(dist,'web-release.json'),'utf8'));
    const current = bundleInfo(dist);
    if (declared.version !== 1 || declared.source !== webSourceId(root)
      || declared.entry !== current.entry || declared.bundle !== current.bundle) return { ready:false, reason:'stale-web-release' };
    return { ready:true, source:declared.source, ...current };
  } catch { return { ready:false, reason:'missing-or-incomplete-web-release' }; }
}
