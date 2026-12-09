import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { importSavedLoreHtml } from '../server/lore-import.js';

const args = process.argv.slice(2);
const sourceId = args.find((arg) => arg.startsWith('--source='))?.slice(9);
const files = args.filter((arg) => !arg.startsWith('--'));
if (!sourceId || !files.length) throw new Error('Provide --source=fandom-zh or --source=backroomszh-org and explicit saved HTML file paths.');
for (const file of files) {
  const filePath = path.resolve(file);
  if ((await stat(filePath)).size > 4000000) throw new Error('lore_import_file_too_large');
  const material = await importSavedLoreHtml(await readFile(filePath, 'utf8'), { sourceId });
  console.log(JSON.stringify({ sourceId, pageTitle: material.pageTitle, url: material.url,
    chars: material.loreSource.chars, sections: material.sections.length, images: material.images.length, retrieval: material.retrieval.method }));
}
