import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DOSSIER_VERSION, buildDossierFactCard } from './source-dossier.js';

export const DEFAULT_DOSSIER_DIR = fileURLToPath(new URL('../.cache/source-dossiers-v1/', import.meta.url));
export function createDossierLibrary({ directory = DEFAULT_DOSSIER_DIR } = {}) {
  const root = path.resolve(directory); let cached = null; let stamp = ''; let pending;
  async function index() {
    const file = path.join(root, 'index.json');
    const info = await stat(file).catch(() => null);
    if (!info) return { version: DOSSIER_VERSION, entries: [], editionDate: '' };
    if (info.size > 12 * 1024 * 1024) throw new Error('dossier_index_size_limit');
    const nextStamp = `${info.mtimeMs}:${info.size}`;
    if (cached && stamp === nextStamp) return cached;
    if (pending) return pending;
    pending = (async () => {
      const value = JSON.parse(await readFile(file, 'utf8'));
      if (value.version !== DOSSIER_VERSION || !Array.isArray(value.entries)
        || value.entries.length > 5000 || value.entries.some((entry) => !/^[a-f0-9]{64}$/u.test(entry.id) || entry.sourceId !== 'fandom-zh' || entry.canon !== 'fandom')) throw new Error('dossier_index_invalid');
      cached = value; stamp = nextStamp; return value;
    })();
    try { return await pending; } finally { pending = null; }
  }
  async function list({ q = '', kind = '', offset = 0, limit = 12 } = {}) {
    const catalog = await index();
    const query = String(q).normalize('NFKC').replace(/_/gu, ' ').trim().toLowerCase().slice(0, 80);
    const terms = query.split(/\s+/u).filter(Boolean);
    const matches = catalog.entries.filter((entry) => (!kind || entry.kind === kind)
      && terms.every((term) => `${entry.pageTitle} ${entry.searchText}`.toLowerCase().includes(term)));
    if (query) {
      const rank = (entry) => {
        const title = entry.pageTitle.normalize('NFKC').toLowerCase();
        return title === query ? 10000 : title.startsWith(query) ? 5000
          : terms.every((term) => title.includes(term)) ? 1000 : 0;
      };
      matches.sort((a, b) => rank(b) - rank(a));
    }
    const start = Math.max(0, Math.min(5000, Math.floor(Number(offset) || 0)));
    const size = Math.max(1, Math.min(30, Math.floor(Number(limit) || 12)));
    return { version: DOSSIER_VERSION, sourceLabel: 'Fandom 中文 · 独立版本', editionDate: catalog.editionDate,
      total: matches.length, catalogTotal: catalog.entries.length, offset: start, limit: size,
      entries: matches.slice(start, start + size).map(({ searchText, ...entry }) => entry),
      warning: '与当前游戏的 Wikidot 版本独立；档案记载不代表当前现场。' };
  }
  async function get(id) {
    if (!/^[a-f0-9]{64}$/u.test(String(id))) return null;
    const catalog = await index();
    if (!catalog.entries.some((entry) => entry.id === id)) return null;
    const file = path.join(root, `${id}.json`);
    const info = await stat(file).catch(() => null);
    if (!info || info.size > 1024 * 1024) return null;
    const dossier = JSON.parse(await readFile(file, 'utf8'));
    if (dossier.id !== id || dossier.version !== DOSSIER_VERSION || dossier.sourceId !== 'fandom-zh' || dossier.canon !== 'fandom'
      || dossier.validatedForGame !== false || dossier.imagesVerified !== false) return null;
    const titleIds = new Map(catalog.entries.map((entry) => [entry.pageTitle, entry.id]));
    return { ...dossier, related: dossier.related.slice(0, 40).map((title) => ({ title, id: titleIds.get(title) || null })),
      redirect: dossier.redirect ? { title: dossier.redirect, id: titleIds.get(dossier.redirect) || null } : null,
      editorialCard: buildDossierFactCard(dossier, { sourceId: dossier.sourceId, canon: dossier.canon }) };
  }
  return { list, get };
}
export const dossierLibrary = createDossierLibrary();
