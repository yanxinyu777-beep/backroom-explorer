import { readFile, writeFile } from 'node:fs/promises';
import { dumpMaterialCache } from '../server/dump-material-cache.js';
import { sourcePageUrl } from '../server/lore-library.js';

const directory = 'artifacts/source-validation/fandom-dump-samples';
const samples = JSON.parse(await readFile(`${directory}/selected-pages.json`, 'utf8'));
const filePages = JSON.parse(await readFile(`${directory}/file-pages.json`, 'utf8'));
const assets = []; const pageCredits = [];
for (const page of samples.pages) {
  const { material } = await dumpMaterialCache.get('fandom-zh', page.title);
  pageCredits.push({ pageTitle: page.title, credits: material.attribution,
    externalLinks: material.links.filter((link) => link.external) });
  for (const ref of material.imageReferences) {
    const fileTitle = `File:${ref.fileName}`;
    const filePage = filePages[fileTitle] || filePages[`文件:${ref.fileName}`];
    assets.push({ pageTitle: page.title, fileName: ref.fileName, caption: ref.caption, section: ref.section,
      sourcePageURL: material.url, filePageURL: sourcePageUrl('fandom-zh', fileTitle),
      fileDescription: filePage?.text ?? null, fileRevisionId: filePage?.revisionId ?? null,
      fileTimestamp: filePage?.timestamp ?? null, originalURL: null,
      status: 'reference-only', licenseStatus: 'unverified-for-this-game',
      // Page credits are evidence for later review, not proof that permission
      // given to the Wiki also applies to our game or a changed image revision.
      creditEvidencePage: page.title, verifiedDimensions: null, qualityPassed: false, sceneMatched: false,
      gameEligible: false });
  }
}
const report = { at: new Date().toISOString(), sourceId: 'fandom-zh', pages: samples.pages.length,
  imageReferences: assets.length, uniqueFiles: new Set(assets.map((asset) => asset.fileName)).size,
  matchedFileDescriptions: assets.filter((asset) => asset.fileRevisionId != null).length,
  originalImagesVerified: 0, licensedForGame: 0, gameEligible: 0,
  externalAuthorResearch: [
    { page: 'https://www.jaredpike.art/projects/dream-pools/', reachableByWebResearch: true,
      result: 'Official project gallery available; no blanket game reuse permission confirmed; not automatically mapped to Wiki GIF revisions.' },
    { page: 'https://www.flickr.com/photos/chris_hawes/8574215048/', reachableByWebResearch: false,
      result: 'Referenced by Level 88 credits; tool access failed; current original and license remain unverified.' },
  ], assets, pageCredits };
await writeFile(`${directory}/asset-audit.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, assets: undefined, pageCredits: undefined }));
