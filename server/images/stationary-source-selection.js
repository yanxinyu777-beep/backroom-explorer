import {originalShotObservation,originalPhotoHold} from './source-shot-observations.js';
import {SOURCE_HTTPS_ALIAS_HOSTS} from './source-host-policy.js';

// Only canonicalize documented HTTP spellings for duplicate detection.
// This never rewrites, fetches, or gives permission for a locator.
function key(value) {
  if (!value) return '';
  try {
    const u = new URL(value);
    if (u.protocol === 'http:' && SOURCE_HTTPS_ALIAS_HOSTS.has(u.hostname) && !u.port && !u.username && !u.password) u.protocol='https:';
    return u.href;
  } catch { return String(value); }
}
const keys = image => [image.rawUrl,image.url,image.assetHash,image.sourceAcquisition?.articleImageUrl].map(key).filter(Boolean);
const stationaryRoles = {wide:[0],medium:[2],detail:[1],closeup:[1,2]};
const score = (observation,text) => (observation?.terms ?? []).reduce((n,term)=>n+Number(text.includes(term)),0);
export function observedStationarySlots(observation,focus='') {
  const roles=observation?stationaryRoles[observation.framing]:null;
  return roles?.filter(slot=>slot!==2 || !focus || !observation.terms.length
    || observation.terms.some(term=>focus.includes(term)||term.includes(focus))) ?? null;
}

export async function sourceShotHints(candidates, readRetainedFraming) {
  const hints=new Map();
  await Promise.all(candidates.map(async image=>{
    if(image?.source!=='wiki' || !image.originalPixelsVerified || !/^[a-f0-9]{64}$/u.test(image.assetHash??'')
      || image.url!=='/api/images/source/'+image.assetHash)return;
    const hint=originalShotObservation(image)??await readRetainedFraming(image.assetHash);
    if(hint)hints.set(image.assetHash,hint);
  }));
  return image=>hints.get(image.assetHash)??null;
}

/** A source work is a candidate, not evidence that the next missing shot
 * exists. Preserve different full-frame alternatives for the SAME slot.
 * Unknown camera scales stay provisional and pass the same original checks.
 * Itinerary node assignments have their own paragraph-bound pipeline. */
export function selectStationarySourceShots(retained, curated, {
  currentText='', specs=[], excluded=[], blockedCurated=[], limit=6, observe=originalShotObservation,
} = {}) {
  const excludedKeys = new Set([...excluded].map(key));
  const blockedCuratedKeys = new Set([...blockedCurated].map(key));
  const reserved = new Set(retained.flatMap(keys));
  const seen = new Set(), rows=[];
  function add(image,isRetained) {
    const ids=keys(image);
    if (!ids.length || ids.some(id=>seen.has(id)||excludedKeys.has(id)||!isRetained&&(reserved.has(id)||blockedCuratedKeys.has(id)))) return;
    ids.forEach(id=>seen.add(id));
    if(isRetained && originalPhotoHold(image.assetHash))return;
    const observation=isRetained?observe(image):null;
    const focus=String(specs.find(s=>s.slot===2)?.visualSpec?.focusObject??'');
    const allowed=observedStationarySlots(observation,focus);
    // An identified door seen at medium distance cannot stand in for a close
    // view of a named tree. Don't let the old remote gallery put it back.
    if (allowed && !allowed.length) return;
    rows.push({image,allowed,rank:score(observation,currentText),preferred:isRetained?null:image.promptSlot});
  }
  retained.forEach(i=>add(i,true));
  curated.forEach(i=>add(i,false));
  const buckets=[[],[],[]];
  // First reserve constrained positions. Then place unclassified alternatives
  // in uncovered slots. A legacy gallery preference only breaks equal ties.
  rows.sort((a,b)=>(a.allowed?.length??4)-(b.allowed?.length??4)||b.rank-a.rank);
  for (const row of rows) {
    const roles=row.allowed??[0,1,2];
    const slot=[...roles].sort((a,b)=>buckets[a].length-buckets[b].length
      || Number(b===row.preferred)-Number(a===row.preferred))[0];
    buckets[slot].push({...row.image,promptSlot:slot});
  }
  const output=[];
  for(let i=0;i<Math.max(...buckets.map(b=>b.length)) && output.length<limit;i++) {
    for(const bucket of buckets) if(bucket[i] && output.length<limit) output.push(bucket[i]);
  }
  return output;
}
