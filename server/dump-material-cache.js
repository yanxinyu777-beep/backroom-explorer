import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalizePageTitle, sourcePageUrl } from './lore-library.js';

export const DEFAULT_DUMP_MATERIAL_DIR = fileURLToPath(new URL('../.cache/wikitext-materials-v1/', import.meta.url));
export function createDumpMaterialCache({ directory = DEFAULT_DUMP_MATERIAL_DIR } = {}) {
  const root = path.resolve(directory);
  function location(sourceId, title) {
    if (sourceId !== 'fandom-zh') throw new Error('dump_material_source_not_verified');
    const name = createHash('sha256').update(`${sourceId}:${normalizePageTitle(title)}`).digest('hex');
    return path.join(root, `${name}.json`);
  }
  function validate(material) {
    if (material?.sourceId !== 'fandom-zh' || material.canon !== 'fandom' || material.language !== 'zh'
      || !material.pageTitle || material.url !== sourcePageUrl(material.sourceId, material.pageTitle)
      || typeof material.rawWikitext !== 'string' || !material.rawWikitext.length || material.loreSource) throw new Error('invalid_raw_dump_material');
    return createHash('sha256').update(material.rawWikitext).digest('hex');
  }
  async function save(material, completeness) {
    const cloned = JSON.parse(JSON.stringify(material));
    const sha256 = validate(cloned);
    if (completeness?.rawPreserved !== true) throw new Error('dump_material_raw_not_preserved');
    if (completeness.validatedForGame === true || completeness.imagesVerified === true) throw new Error('dump_material_cannot_promote_to_verified');
    await mkdir(root, { recursive: true });
    const target = location(cloned.sourceId, cloned.pageTitle);
    const temporary = `${target}.tmp-${randomUUID()}`;
    const record = { version: 1, material: cloned, completeness: { ...completeness, validatedForGame: false, imagesVerified: false }, sha256, archivedAt: new Date().toISOString() };
    await writeFile(temporary, JSON.stringify(record, null, 2));
    await rename(temporary, target);
    return record;
  }
  async function get(sourceId, title) {
    try {
      const record = JSON.parse(await readFile(location(sourceId, title), 'utf8'));
      if (record.version !== 1 || record.completeness?.rawPreserved !== true
        || record.completeness.validatedForGame !== false || record.completeness.imagesVerified !== false
        || record.material.sourceId !== sourceId || normalizePageTitle(record.material.pageTitle) !== normalizePageTitle(title)
        || validate(record.material) !== record.sha256) return null;
      return record;
    } catch { return null; }
  }
  return Object.freeze({ directory: root, save, get });
}
export const dumpMaterialCache = createDumpMaterialCache();
