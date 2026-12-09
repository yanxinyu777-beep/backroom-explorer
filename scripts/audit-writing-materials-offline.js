// Deterministic cached-source audit: never calls the lore fetcher or any model.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLevelResourceCache, DEFAULT_LEVEL_RESOURCE_CACHE_PATH } from '../server/level-resource-cache.js';
import { LORE_SOURCE_VERSION, hasCompleteLore, selectLoreForTurn } from '../server/lore-source.js';
import { normalizeRuntimeLevel } from '../server/level-enhancer.js';
import { buildSourceLevelIntro, INTRO_GROUPS } from '../server/source-level-intro.js';
import { buildSceneCardFromContext } from '../server/adapters/scene-card-adapter.js';
import { compileSceneWritingFacts } from '../server/narrative/scene-blocks.js';
import { buildKnowledgeFrame } from '../server/narrative/knowledge-frame.js';
import { selectWritingEvidence } from '../server/narrative/writing-evidence.js';
import { consolidateWritingFacts, writingFactSignature } from '../server/narrative/development-plan.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const reportArg = args.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
const mediaArg = args.find((arg) => arg.startsWith('--media-manifest='))?.slice('--media-manifest='.length);
const clientDate = args.find((arg) => arg.startsWith('--client-date='))?.slice('--client-date='.length) || '2026-10-08';
assert.match(clientDate, /^\d{4}-\d{2}-\d{2}$/u, 'Client date must be an explicit ISO date');
const output = path.resolve(root, reportArg || `artifacts/source-validation/source-materials-200-${clientDate}.json`);
assert.ok(output.startsWith(`${path.join(root, 'artifacts', 'source-validation')}${path.sep}`), 'Report must stay inside source-validation');
let networkAttempts = 0;
globalThis.fetch = async () => { networkAttempts++; throw new Error('offline_audit_network_forbidden'); };
const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const cache = createLevelResourceCache();
const levels = await cache.list();
assert.ok(levels.length > 0 && levels.length <= 200);
const rawCacheHash = hash(await readFile(DEFAULT_LEVEL_RESOURCE_CACHE_PATH));
const sourceFiles = ['server/narrative/development-plan.js', 'server/narrative/knowledge-frame.js',
  'server/narrative/writing-evidence.js', 'server/narrative/scene-blocks.js',
  'server/adapters/scene-card-adapter.js', 'server/lore-source.js', 'server/source-level-intro.js', 'server/source-turn-scope.js', 'server/scene-source.js',
  'server/level-identity.js', 'server/runtime-fact-contract.js'];
const versions = Object.fromEntries(await Promise.all(sourceFiles.map(async (name) => [name, hash(await readFile(path.join(root, name)))])));
const rows = [];
for (const original of levels) {
  const before = JSON.stringify(original);
  const level = normalizeRuntimeLevel(original);
  const archive = original.loreSource;
  const selection = selectLoreForTurn(level);
  const intro = buildSourceLevelIntro(level);
  const introItems = intro.levelIntroSections.flatMap((section) => section.items);
  const introMismatches = introItems.filter((item) => !item.evidence.includes(item.text)
    || item.evidence !== clean(archive?.entries[item.sourceRef.entryIndex]?.text)
    || item.sourceRef.url !== intro.levelIntroSource?.url).map((item) => item.sourceRef.entryIndex);
  const card = buildSceneCardFromContext({ level, actionText: '观察周围环境', context: {}, turnContract: {} });
  const currentWriting = compileSceneWritingFacts(card);
  const consolidatedWriting = consolidateWritingFacts(currentWriting);
  const complete = selectWritingEvidence(card.levelFacts.validationFacts || [], card, { maxFacts: Infinity });
  const frame = buildKnowledgeFrame(complete.facts);
  const focuses = currentWriting.flatMap((text, index) => {
    const signature = writingFactSignature(text);
    return signature.dimensions.map((dimension) => ({ key: `${signature.role}|${signature.scope}|${dimension}`, index }));
  });
  const repeatedFocus = [...new Set(focuses.map(({ key }) => key))].map((key) => ({ key,
    indices: focuses.filter((focus) => focus.key === key).map(({ index }) => index) })).filter(({ indices }) => indices.length > 1);
  let sameIdentity = false;
  try { const url = new URL(archive?.url); sameIdentity = ['backrooms-wiki-cn.wikidot.com', 'brcn.backroomswiki.cn'].includes(url.hostname)
    && decodeURIComponent(url.pathname).replace(/\/$/u, '') === `/${level.slug}`; } catch { /* explicit mismatch */ }
  const permissions = (archive?.entries || []).filter((entry) => /(?:图片|图像|照片).{0,100}(?:CC[- ]?BY|许可|协议|授权)/iu.test(entry.text));
  const gaps = [];
  if (!sameIdentity) gaps.push('source_identity_mismatch');
  if (!hasCompleteLore(level)) gaps.push('incomplete_archive');
  if (!introItems.length) gaps.push('missing_source_introduction');
  if (introMismatches.length) gaps.push('introduction_evidence_mismatch');
  if (!currentWriting.length) gaps.push('missing_current_writing_material');
  if (currentWriting.length < 4) gaps.push('sparse_writer_packet_requires_review');
  if (repeatedFocus.length) gaps.push('final_packet_repeated_property_focus');
  if (level.gallery?.length && !permissions.length && !/(?:图像名|名称)[：:].*(?:授权|许可)/u.test(archive?.license || '')) gaps.push('image_specific_license_unconfirmed');
  if (selection.active && !selection.entries.some((entry) => /入口处|最先到达|最初到达/u.test(entry.text))) gaps.push('default_region_not_proven_arrival');
  assert.equal(JSON.stringify(original), before, `Source mutated: ${level.slug}`);
  rows.push({ slug: level.slug, url: archive?.url, sourceIdentityVerified: sameIdentity,
    archiveVersion: archive?.version, archiveEntries: archive?.entries.length || 0, archiveChars: archive?.chars || 0,
    completeArchive: hasCompleteLore(level), archiveHash: hash(JSON.stringify(archive?.entries || [])),
    selectedRegion: selection.active, availableRegions: selection.availableSections,
    introItems: introItems.length, introGroups: INTRO_GROUPS.map(([id]) => ({ id, count: intro.levelIntroSections.find((section) => section.id === id)?.items.length || 0 })),
    introEvidenceMismatches: introMismatches, writingFacts: currentWriting, consolidatedWritingFacts: consolidatedWriting,
    repeatedFocus, fullValidationFactCount: card.levelFacts.validationFacts?.length || 0,
    knowledgeRoles: Object.fromEntries(Object.entries(frame).map(([role, facts]) => [role, facts.length])),
    withheldCount: complete.withheld.length, mediaReferences: level.gallery?.length || 0,
    imagePermissionStatements: permissions.map((entry) => ({ section: entry.section, text: entry.text })), gaps });
}
assert.equal(networkAttempts, 0);
assert.equal(hash(await readFile(DEFAULT_LEVEL_RESOURCE_CACHE_PATH)), rawCacheHash, 'Persistent cache mutated');
const changedImplementationFiles = (await Promise.all(sourceFiles.map(async (file) =>
  hash(await readFile(path.join(root, file))) === versions[file] ? '' : file))).filter(Boolean);
const complexSlugs = ['level-37', 'level-0', 'level-c-49', 'level-c-1923', 'level-c-1712',
  'level-c-1235', 'level-189', 'level-11', 'level-c-690', 'level-c-816', 'level-c-801', 'level-944'];
const totals = { levels: rows.length, completeArchives: rows.filter((row) => row.completeArchive).length,
  sourceIdentityMismatches: rows.filter((row) => !row.sourceIdentityVerified).map((row) => row.slug),
  archiveEntries: rows.reduce((count, row) => count + row.archiveEntries, 0),
  sourceChars: rows.reduce((count, row) => count + row.archiveChars, 0),
  introductionItems: rows.reduce((count, row) => count + row.introItems, 0),
  introEvidenceMismatches: rows.reduce((count, row) => count + row.introEvidenceMismatches.length, 0),
  missingIntroductions: rows.filter((row) => !row.introItems).map((row) => row.slug),
  missingWritingPackets: rows.filter((row) => !row.writingFacts.length).map((row) => row.slug),
  repeatedPropertyPacketCount: rows.filter((row) => row.repeatedFocus.length).length,
  sparseWritingPackets: rows.filter((row) => row.writingFacts.length < 4).map((row) => row.slug),
  mediaReferences: rows.reduce((count, row) => count + row.mediaReferences, 0),
  mediaPermissionUnconfirmed: rows.filter((row) => row.gaps.includes('image_specific_license_unconfirmed')).map((row) => row.slug) };
const report = { clientDate, generatedAt: new Date().toISOString(), scope: 'primary-wikidot-cache-only',
  archiveContract: LORE_SOURCE_VERSION, versions, rawCacheHash, totals,
  implementationStableDuringAudit: changedImplementationFiles.length === 0, changedImplementationFiles,
  complexReviewSelection: rows.filter((row) => complexSlugs.includes(row.slug)), rows,
  networkAttempts, modelCalls: 0, imageCalls: 0, persistentCacheChanged: false,
  limitations: ['Literal identity/evidence audit and review flags, NOT full semantic or literary certification.',
    'Default region is not proof of player arrival; unresolved flags require source and session review.',
    'Media URLs are references, not acquired/usable/scene-qualified files; no media downloaded by this audit.',
    'Fandom archive remains independent; no same-number material is merged.'] };
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
if (mediaArg) {
  const mediaOutput = path.resolve(root, mediaArg);
  assert.ok(mediaOutput.startsWith(`${path.join(root, 'artifacts', 'source-validation')}${path.sep}`), 'Media manifest must stay inside source-validation');
  const withMedia = levels.filter((level) => Array.isArray(level.gallery) && level.gallery.length).slice(0, 20);
  const references = withMedia.flatMap((level) => level.gallery.map((image) => ({ level: level.slug,
    url: image.rawUrl || image.url, sourcePage: level.loreSource.url,
    caption: image.caption || '', status: 'reference-only',
    acquisitionVerified: false, sceneQualified: false, imageLicenseVerified: false })));
  await mkdir(path.dirname(mediaOutput), { recursive: true });
  await writeFile(mediaOutput, `${JSON.stringify(references, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ mediaManifest: mediaOutput, levels: withMedia.length, references: references.length,
    note: 'Reference-only input for the image transfer diagnostic; not a license/quality certificate.' }));
}
console.log(JSON.stringify({ artifact: output, ...totals, implementationStableDuringAudit: changedImplementationFiles.length === 0,
  changedImplementationFiles, networkAttempts, modelCalls: 0, imageCalls: 0 }));
