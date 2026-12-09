// Experimental, source-bound room selection. This never approves game text,
// images, source facts or an action. Geometric details remain art interpretation.
import { createHash } from 'node:crypto';
import { primarySourceContentHash, isArchivablePrimaryLevel } from '../../server/primary-source-archive.js';
import { createInitialSourceScope, validateSourceScope, projectSourceTurn, SOURCE_TURN_PROJECTION_VERSION } from '../../server/source-turn-scope.js';
import { extractCurrentVisualEvidence } from '../../server/images/current-scene-evidence.js';

export const ROOM_BLUEPRINT_VERSION = 'source-bound-room-blueprint-v3-split-phase-lineage';
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const clean = value => String(value || '').replace(/\s+/gu, ' ').trim();
const fail = (code, detail = '') => { throw Object.assign(new Error(`${code}${detail ? `: ${detail}` : ''}`), { code, retryable: false }); };
export const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };

// Families are selected by current source properties, NOT a slug allowlist.
// Unsupported worlds stop here; they never fall back to the bathroom picture.
const FAMILIES = [
  { id: 'white-ceramic-bathroom', phase: 'before-bathing', requires: [
    ['room', /卫生间|浴室/u], ['bath', /浴缸/u], ['basin', /洗手台/u],
    ['white-tile', /(?:光滑、洁白|洁白|白色).{0,8}瓷砖/u], ['white-light', /白光/u],
  ], caption: '封闭卫生间里的白色瓷砖覆着凝露，白光照亮洗手台和空浴缸。洗护用品摆在器具边缘。',
  },
  { id: 'partitioned-paper-rooms', phase: 'ordinary-room', requires: [
    ['room', /房间/u], ['yellow-paper', /泛黄的墙纸|黄色.{0,5}墙纸/u],
    ['damp-carpet', /潮湿的地毯|浸湿地毯/u], ['fluorescent', /荧光灯/u],
  ], caption: '泛黄墙纸与潮湿地毯延伸到空荡房间的拐角。荧光灯照着不规则分隔的空间，没有摆入家具。',
  },
];

/** captions are explicit experimental scene selections, not wiki quotations
 * or literary drafts. They bind the experiment so later text changes cannot
 * silently reuse a complete image approval. Production use is not enabled. */
export function compileRoomBlueprint(archive, { sourceScope, caption, captionRole = 'source-sample-caption', phase } = {}) {
  if (!archive || archive.version !== 'primary-source-archive-v1' || archive.canon !== 'wikidot'
    || archive.sourceId !== 'wikidot-cn' || archive.key !== archive.level?.slug
    || !isArchivablePrimaryLevel(archive.level) || archive.level.loreSource.truncated !== false
    || primarySourceContentHash(archive.level) !== archive.sourceHash) fail('SCENE_BLUEPRINT_SOURCE_INVALID');
  if (captionRole !== 'source-sample-caption') fail('SCENE_BLUEPRINT_PRODUCTION_NOT_ENABLED');
  const level = archive.level;
  const scope = sourceScope || createInitialSourceScope(level);
  if (!validateSourceScope(level, scope) || !scope.location && !scope.region) fail('SCENE_BLUEPRINT_SCOPE_UNBOUND');
  const projection = projectSourceTurn(level, scope);
  // Current descriptions only. Exits, memories, hypotheses and not-triggered
  // phases never establish a current material or scene family.
  const observations = projection.observations.filter(unit => unit.role === 'observation');
  const family = FAMILIES.find(candidate => candidate.requires.every(([, pattern]) => observations.some(unit => pattern.test(unit.text))));
  if (!family) fail('SCENE_BLUEPRINT_UNSUPPORTED_SOURCE');
  if (phase && phase !== family.phase) fail('SCENE_BLUEPRINT_PHASE_UNSUPPORTED');
  const selectedCaption = clean(caption ?? family.caption);
  if (!selectedCaption || selectedCaption.length > 10000) fail('SCENE_BLUEPRINT_CAPTION_INVALID');
  const captionObservations = extractCurrentVisualEvidence(selectedCaption, { retainOriginal: true });
  const captionClaims = captionObservations.flatMap(row => row.text.split(/[，,。；]/u));
  const positiveCaptionHas = pattern => captionClaims.some(clause => {
    const match = clause.match(pattern);
    return match && !/(?:没有|未见|不见|不含|不存在|看不到|看不见|尚未|还未|还没|未曾)[^，,]{0,12}$/u.test(clause.slice(0, match.index))
      && !/^(?:未出现|不可见|不存在)/u.test(clause.slice(match.index + match[0].length));
  });
  if (family.id === 'white-ceramic-bathroom'
    && positiveCaptionHas(/(?:开始|正在|持续)?注水|小黄鸭|橘黄|橙光|黄光|积满.{0,4}水|水面.{0,8}到达/u)) fail('SCENE_BLUEPRINT_PHASE_UNSUPPORTED');
  if (family.id === 'partitioned-paper-rooms'
    && positiveCaptionHas(/红色墙纸|红墙|楼梯|水池|浴缸|洗手台|桌子|办公桌|镜子|窗户/u)) fail('SCENE_BLUEPRINT_CONTENT_UNSUPPORTED');
  const evidence = family.requires.map(([feature, pattern]) => {
    const unit = observations.find(item => pattern.test(item.text));
    const entry = level.loreSource.entries[unit.sourceRef.entryIndex];
    if (!entry || !clean(entry.text).includes(clean(unit.text))) fail('SCENE_BLUEPRINT_SOURCE_SPAN_INVALID');
    return { feature, text: unit.text, evidence: entry.text, role: 'source-observation',
      sourceRef: { url: level.loreSource.url, entryIndex: unit.sourceRef.entryIndex, section: entry.section } };
  });
  if (family.id === 'white-ceramic-bathroom') {
    // A generic bath/basin family is not permission to donate this fixture
    // kit's cupboard, wash containers or water beads to another source.
    // Closed cupboard existence is supported by the before-bathing rule;
    // its contents are never opened/placed by this art sample. Condensation
    // is an explicit source-permitted sample condition, NOT a player state.
    const supports = [
      ['wash-supplies', observations, /沐浴露[^。]{0,16}洗发水|洗发水[^。]{0,16}沐浴露/u, 'source-observation'],
      ['closed-cupboard', projection.knowledge, /在沐浴前[^。]{0,60}洗手台下的柜子/u, 'source-before-bathing-support'],
      ['condensation-law', projection.knowledge, /湿度[^。]{0,40}(?:雾汽|雾气|水雾)[^。]{0,35}凝结/u, 'source-conditional-law'],
    ];
    for (const [feature, units, pattern, role] of supports) {
      const unit = units.find(row => pattern.test(row.text));
      if (!unit) fail('SCENE_BLUEPRINT_KIT_UNSUPPORTED', feature);
      if (feature === 'condensation-law') {
        // The source projection now separates the permanent thin film from
        // the humidity-dependent droplets. Both clauses must still belong
        // to the SAME retained tile description; do not join another room's
        // humidity rule to these tiles or make that condition current.
        const permanent = observations.find(row => row.sourceRef.entryIndex === unit.sourceRef.entryIndex
          && /瓷砖[^。]{0,30}水雾/u.test(row.text));
        if (!permanent) fail('SCENE_BLUEPRINT_KIT_UNSUPPORTED', feature);
        const original = level.loreSource.entries[permanent.sourceRef.entryIndex];
        evidence.push({ feature: 'permanent-tile-mist', text: permanent.text, evidence: original.text,
          role: 'source-observation', sourceRef: { url: level.loreSource.url, entryIndex: permanent.sourceRef.entryIndex,
            section: original.section, charStart: permanent.sourceRef.charStart, charEnd: permanent.sourceRef.charEnd } });
      }
      const entry = level.loreSource.entries[unit.sourceRef.entryIndex];
      if (!entry || !clean(entry.text).includes(clean(unit.text))) fail('SCENE_BLUEPRINT_SOURCE_SPAN_INVALID');
      evidence.push({ feature, text: unit.text, evidence: entry.text, role,
        sourceRef: { url: level.loreSource.url, entryIndex: unit.sourceRef.entryIndex, section: entry.section } });
    }
  }
  const areaEvidence = observations.find(unit => /占地面积.{0,8}\d+(?:\.\d+)?\s*(?:m2|m²|平方米)/iu.test(unit.text));
  const sourceArea = areaEvidence ? Number(areaEvidence.text.match(/占地面积.{0,8}?(\d+(?:\.\d+)?)\s*(?:m2|m²|平方米)/iu)?.[1]) : null;
  if (sourceArea && family.id === 'white-ceramic-bathroom' && (sourceArea < 8 || sourceArea > 16)) fail('SCENE_BLUEPRINT_GEOMETRY_UNSUPPORTED');
  return freeze({ version: ROOM_BLUEPRINT_VERSION, sourceProjectionVersion: SOURCE_TURN_PROJECTION_VERSION, family: family.id, phase: family.phase,
    source: { key: archive.key, canon: archive.canon, sourceId: archive.sourceId, url: level.loreSource.url, archiveHash: archive.sourceHash,
      entryIndices: [...new Set(evidence.map(row => row.sourceRef.entryIndex))], facts: evidence.map(row => row.text), evidence },
    scope, sourceScopeHash: hash(scope),
    binding: { caption: selectedCaption, captionRole, captionSHA256: hash(selectedCaption), approvedGameText: false,
      displayBody: false, productionEligible: false },
    dimensions: { sourceArea: Number.isFinite(sourceArea) ? sourceArea : null,
      role: 'source-area-when-explicit-otherwise-art-layout' },
    artDisclosure: '器具造型、摆放、具体尺寸、纸面图案和摄影是美术解释，不是新增文档事实。',
    ...(family.id === 'white-ceramic-bathroom' ? { artState: {
      condensation: 'source-permitted-high-humidity-sample-not-player-state', cupboard: 'closed', bathing: 'not-started',
      grantsPlayerConditionActivation: false,
    } } : {}),
    grantsImageApproval: false,
  });
}

export function verifyBlueprintBinding(blueprint, { archive, caption = blueprint?.binding?.caption, sourceScope = blueprint?.scope } = {}) {
  if (hash(clean(caption)) !== blueprint?.binding?.captionSHA256 || hash(sourceScope) !== blueprint?.sourceScopeHash)
    fail('SCENE_BLUEPRINT_BINDING_CHANGED');
  const checked = compileRoomBlueprint(archive, { caption, sourceScope, phase: blueprint?.phase });
  if (hash(checked) !== hash(blueprint)) fail('SCENE_BLUEPRINT_BINDING_CHANGED');
  return true;
}
