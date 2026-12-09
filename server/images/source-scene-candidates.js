import crypto from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isArchivablePrimaryLevel, primarySourceContentHash } from '../primary-source-archive.js';
import { createSourceOriginalAssetStore } from '../source-original-assets.js';
import { collectSourceOriginalReferences, createSourceOriginalResolver } from './source-original-resolver.js';
import { collectSourceAssetCandidates, createSourceAssetAcquirer } from './source-asset-acquirer.js';
import { indexedArticlePhotos, validateCitedOriginal, INDEXED_PHOTO_VERSION } from './indexed-photo-credit.js';
import { createCitedWitnessReader } from './cited-photo-witness.js';

export const SOURCE_SCENE_CANDIDATE_VERSION = 'offline-source-scene-candidate-v1';
const root = fileURLToPath(new URL('../../', import.meta.url));
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const identityKeys = ['sourceId', 'canon', 'levelSlug', 'sourcePage', 'archiveVersion', 'archiveHash'];
const sameIdentity = (left, right) => identityKeys.every((key) => left?.[key] === right?.[key]);
const failure = (code) => Object.assign(new Error(code), { code, retryable: false });

/** These are retained, image-specific statements, not arbitrary caller flags.
 * The collector rechecks each exact statement against the CURRENT source and
 * exact image URL. A Commons claimed license alone does not become approval. */
export async function readRetainedImageCredits({ directory = path.join(root, 'data/source-image-credits-v1') } = {}) {
  if (!path.isAbsolute(directory)) throw failure('SOURCE_SCENE_CREDIT_DIRECTORY_INVALID');
  let names;
  try { names = await readdir(directory); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const documents = [];
  for (const name of names.filter((item) => /^[a-z0-9._-]*image-credit[a-z0-9._-]*\.json$/iu.test(item)).sort().slice(0, 64)) {
    const file = path.join(directory, name);
    const info = await stat(file);
    if (!info.isFile() || info.size > 256 * 1024) continue;
    try { documents.push(JSON.parse(await readFile(file, 'utf8'))); } catch { /* A corrupt statement grants no permission. */ }
  }
  return documents;
}

function retainedLevel(level) {
  if (!isArchivablePrimaryLevel(level) || level.loreSource.truncated
    || level.url !== level.loreSource.url
    || [level.sourceIdentity, level.loreSource.sourceIdentity].some((item) => item
      && (item.sourceId !== 'wikidot-cn' || item.canon !== 'wikidot'))) return null;
  return structuredClone(level);
}

/** Normal game input is the selected level's current, complete source, not a
 * second archive lookup that may silently substitute a different revision.
 * All acquisition here is OFFLINE. No request budget is opened or enlarged.
 * Unlicensed originals remain diagnostic candidates, never display candidates.
 */
export function createSourceSceneCandidateAdapter({
  metadataCacheDirectory = path.join(root, '.cache/source-original-resolutions-v1'),
  sourceCacheDirectory = path.join(root, '.cache/source-images'),
  originalAssetStore = createSourceOriginalAssetStore(),
  readCredits = readRetainedImageCredits,
  verifyCitedWitness = createCitedWitnessReader(),
} = {}) {
  if (typeof readCredits !== 'function' || typeof originalAssetStore?.read !== 'function') {
    throw failure('SOURCE_SCENE_ADAPTER_CONFIGURATION');
  }
  const resolver = createSourceOriginalResolver({ cacheDirectory: metadataCacheDirectory, maxReferences: 15 });
  const acquirer = createSourceAssetAcquirer({ sourceCacheDirectory, originalAssetStore,
    maxAssets: 3, maxNetworkCalls: 0 });
  return {
    async prepare(level, { signal, limit = 6, excludeIdentities = [] } = {}) {
      signal?.throwIfAborted();
      if (!Number.isSafeInteger(limit) || limit < 0 || limit > 6 || !Array.isArray(excludeIdentities)) {
        throw failure('SOURCE_SCENE_CANDIDATE_LIMIT_INVALID');
      }
      const report = { version: SOURCE_SCENE_CANDIDATE_VERSION, mode: 'offline-current-source',
        sourceHttpCalls: 0, modelHttpCalls: 0, approvalGranted: false,
        randomPoolChanged: false, playerSaveReadOrChanged: false,
        finalTextReviewed: false, sameSceneThreeViewsProved: false, results: [] };
      const snapshot = retainedLevel(level);
      const issued = new Map();
      const loadAsset = async (image) => {
        signal?.throwIfAborted();
        const issuedCandidate = issued.get(image?.sourceCandidateId);
        if (!issuedCandidate || image.sourceCandidateVersion !== SOURCE_SCENE_CANDIDATE_VERSION
          || !sameIdentity(image.sourceIdentity, issuedCandidate.sourceIdentity)
          || image.sourceIdentity && Object.keys(image.sourceIdentity).length !== identityKeys.length
          || image.source !== 'wiki' || image.rawUrl !== issuedCandidate.rawUrl
          || image.assetHash !== issuedCandidate.assetHash || image.url !== issuedCandidate.url
          || image.width !== issuedCandidate.width || image.height !== issuedCandidate.height
          || hash(JSON.stringify(image.credit)) !== hash(JSON.stringify(issuedCandidate.credit))
          || issuedCandidate.sourceAcquisition?.citedWorkPage &&
             hash(JSON.stringify(image.sourceAcquisition))!==hash(JSON.stringify(issuedCandidate.sourceAcquisition))
          || hash(JSON.stringify(image.originalSourceAttribution ?? null))
            !== hash(JSON.stringify(issuedCandidate.originalSourceAttribution ?? null))) {
          throw failure('SOURCE_SCENE_CANDIDATE_UNBOUND');
        }
        const asset = await originalAssetStore.read(issuedCandidate.assetHash);
        signal?.throwIfAborted();
        if (!asset || asset.assetHash !== issuedCandidate.assetHash || !Buffer.isBuffer(asset.buffer)
          || hash(asset.buffer) !== issuedCandidate.assetHash || asset.width !== issuedCandidate.width
          || asset.height !== issuedCandidate.height) throw failure('SOURCE_SCENE_ORIGINAL_UNAVAILABLE');
        return asset;
      };
      if (!snapshot || limit === 0) return { candidates: [], heldIdentities: [], loadAsset,
        report: { ...report, status: snapshot ? 'zero-candidate-limit' : 'complete-current-primary-source-required' } };
      const archive = { entries: [{ slug: snapshot.slug, level: snapshot }] };
      const references = collectSourceOriginalReferences({ archive });
      const metadata = await resolver.resolve({ references, live: false, signal });
      signal?.throwIfAborted();
      const credits = await readCredits();
      signal?.throwIfAborted();
      const plan = collectSourceAssetCandidates({ archive, creditManifests: credits,
        originalResolutions: metadata.resolutions });
      const exclusions = new Set(excludeIdentities.map((item) => String(item || '').trim()));
      const hasPermission = candidate => candidate.credit.imageLicenseEvidenceRetained === true
        && candidate.credit.imageLicenseVerified === true && candidate.credit.permissionScope === 'this-image';
      // Licence evidence belongs to the current SOURCE, not successful pixel
      // decoding. A missing/corrupt/timed-out file must not fall through into
      // the old remote gallery path and acquire permission by availability.
      const heldIdentities = [...new Set(plan.candidates.filter(candidate => !hasPermission(candidate)).map(candidate => candidate.sourceUrl))];
      report.heldPermissionCandidates = plan.candidates.filter(candidate => !hasPermission(candidate)).map(candidate => ({
        candidateId: candidate.candidateId, sourceIdentity: candidate.sourceIdentity, sourceUrl: candidate.sourceUrl,
        credit: candidate.credit, ...(candidate.originalSourceAttribution ? { originalSourceAttribution: candidate.originalSourceAttribution } : {}),
        pixelsInspected: false, approvedForDisplay: false,
      }));
      const selected = plan.candidates.filter(candidate => hasPermission(candidate) && !exclusions.has(candidate.sourceUrl)).slice(0, limit);
      const candidates = []; const seenPixels = new Set();
      for (let offset = 0; offset < selected.length; offset += 3) {
        const batch = await acquirer.acquire({ candidates: selected.slice(offset, offset + 3), live: false, signal });
        signal?.throwIfAborted();
        report.results.push(...batch.report.results);
        for (const asset of batch.assets) {
          const candidate = asset.candidate;
          // This exact image's retained statement is still checked. Official
          // imageinfo, URL/cache membership and decoded pixels do not supply it.
          if (candidate.credit.imageLicenseEvidenceRetained !== true
            || candidate.credit.imageLicenseVerified !== true || candidate.credit.permissionScope !== 'this-image') {
            continue;
          }
          if (seenPixels.has(asset.assetHash)) continue;
          seenPixels.add(asset.assetHash);
          const row = batch.report.results.find((item) => item.candidateId === candidate.candidateId);
          const sceneCandidate = { sourceCandidateVersion: SOURCE_SCENE_CANDIDATE_VERSION,
            sourceCandidateId: candidate.candidateId, sourceIdentity: structuredClone(candidate.sourceIdentity),
            rawUrl: candidate.sourceUrl, url: asset.immutable.url,
            source: 'wiki', assetHash: asset.assetHash, width: asset.width, height: asset.height,
            originalPixelsVerified: true, qualityVerified: false, semanticReviewRequired: true,
            caption: candidate.appearances.find((item) => item.caption)?.caption || `${snapshot.label || snapshot.slug} 来源原图`,
            focus: '50% 50%', zoom: 1, fallbackUrls: [],
            credit: structuredClone(candidate.credit),
            ...(candidate.originalSourceAttribution ? { originalSourceAttribution: structuredClone(candidate.originalSourceAttribution) } : {}),
            sourceAcquisition: { storage: row?.storage, snapshotFetchedAt: row?.snapshotFetchedAt ?? null,
              listedOnRetainedSource: true, appearances: structuredClone(candidate.appearances),
              originalBytesUnchanged: true, approvalGranted: false,
              permissionEvidenceRetained: true, finalTextReviewed: false, sceneApprovalGranted: false } };
          issued.set(sceneCandidate.sourceCandidateId, structuredClone(sceneCandidate));
          candidates.push(sceneCandidate);
        }
      }
      report.sourceIdentity = plan.candidates[0]?.sourceIdentity ?? null;
      const catalogs=credits.filter(d=>d?.version===INDEXED_PHOTO_VERSION && d.level===snapshot.slug && d.sourcePage===snapshot.url
        && d.sourceId==='wikidot-cn' && d.canon==='wikidot' && Array.isArray(d.works) && d.works.length<=24
        && d.primarySourceHash===primarySourceContentHash(snapshot));
      let citedCount=0;
      if(catalogs.length===1 && candidates.length<limit){
        const doc=catalogs[0],refs=indexedArticlePhotos(snapshot),records=doc.works;
        const sourceIdentity={sourceId:doc.sourceId,canon:doc.canon,levelSlug:doc.level,sourcePage:doc.sourcePage,
          archiveVersion:snapshot.loreSource.version,archiveHash:hash(JSON.stringify(snapshot.loreSource))};
        for(const row of records) {
          signal?.throwIfAborted();if(candidates.length>=limit)break;
          const ref=refs.find(r=>r.refId===row?.refId);
          if(!ref||records.filter(r=>r?.refId===ref.refId || r?.asset?.hash===row.asset?.hash || r?.articleImage?.hash===row.articleImage?.hash).length!==1
            || !validateCitedOriginal(row,ref,snapshot))continue;
          const a=row.asset,b=row.articleImage,p=row.publisher,url='/api/images/source/'+a.hash;
          if(seenPixels.has(a.hash)||seenPixels.has(b.hash)||candidates.some(c=>c.rawUrl===b.url)
            ||[url,b.url,p.workPage,a.hash].some(k=>exclusions.has(k)))continue;
          let image;try{image=await originalAssetStore.read(a.hash);}catch{signal?.throwIfAborted();continue;}
          if(!image || !await verifyCitedWitness(row,ref,image,signal))continue;
          signal?.throwIfAborted();
          const credit={status:'indexed-article-and-publisher-original',imageLicenseVerified:true,imageLicenseEvidenceRetained:true,
            permissionScope:'this-image',creator:p.creator,sourcePage:snapshot.url,workPage:p.canonicalPage,workTitle:p.title,
            license:p.license,licenseUrl:p.licenseUrl,modifications:'摄影者原件，像素未修改',legalOrSceneApproval:false};
          const item={sourceCandidateVersion:SOURCE_SCENE_CANDIDATE_VERSION,sourceCandidateId:row.digest,sourceIdentity,
            rawUrl:url,url,source:'wiki',assetHash:a.hash,width:a.width,height:a.height,originalPixelsVerified:true,
            qualityVerified:false,semanticReviewRequired:true,caption:b.caption||p.title,focus:'50% 50%',zoom:1,fallbackUrls:[],credit,
            sourceAcquisition:{storage:'immutable-cited-native-original',citedWorkPage:p.canonicalPage,articleImageUrl:b.url,
              entryDigest:ref.entryDigest,listedOnRetainedSource:true,originalBytesUnchanged:true,permissionEvidenceRetained:true,
              approvalGranted:false,sceneApprovalGranted:false,finalTextReviewed:false}};
          candidates.push(item);issued.set(item.sourceCandidateId,structuredClone(item));seenPixels.add(a.hash);citedCount++;
        }
        report.sourceIdentity??=sourceIdentity;
      }
      if(catalogs.length)report.citedNativeOriginalCount=citedCount;
      report.originalReferenceCount = references.length;
      report.resolvedOriginalReferenceCount = metadata.resolutions.length;
      report.originalMetadataResults = metadata.report.results;
      report.listedCandidateCount = plan.candidates.length+citedCount;
      report.attemptedCandidateCount = selected.length;
      report.retainedLicensedCandidateCount = candidates.length;
      report.heldMissingImagePermissionCount = heldIdentities.length;
      return { candidates, heldIdentities, loadAsset, report };
    },
  };
}

const adapter = createSourceSceneCandidateAdapter();
export const prepareSourceSceneCandidates = (...args) => adapter.prepare(...args);
