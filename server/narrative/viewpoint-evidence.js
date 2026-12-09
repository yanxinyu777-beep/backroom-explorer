import { extractCurrentVisualEvidence } from '../images/current-scene-evidence.js';
import { buildKnowledgeFrame } from './knowledge-frame.js';

export function reportedInteriorObjects(card = {}) {
  const facts = card.levelFacts?.allowedFacts ?? [];
  const objects = card.levelFacts?.documentedObjects ?? [];
  const interiorClauses = facts.filter((fact) => /仅能通过.{0,24}口述|只能听.{0,24}讲述/u.test(fact))
    .flatMap((fact) => fact.split(/[，。！？；]/u))
    .filter((clause) => /顶楼|室内|屋内|内部|地下室|密室/u.test(clause));
  return [...new Set(objects.filter((object) => object.length >= 2 && interiorClauses.some((clause) => clause.includes(object))))];
}

export function findViewpointEvidenceIssues(narrative, card = {}) {
  const indirect = reportedInteriorObjects(card);
  const issues = [];
  const facts = card.levelFacts?.allowedFacts || [];
  const frame = buildKnowledgeFrame(facts);
  // Historical demonstrations are evidence about a rule, not an actor in
  // today's room. Keep narration of the report; reject replaying it as sight.
  const knownCurrentPeople = facts.some((fact) => !buildKnowledgeFrame([fact]).reported.length
    && /(?:居住|聚集|来往|可遇见|可以遇见|能够遇见)[^。！？]{0,16}(?:流浪者|行人|居民|人群)/u.test(fact))
    || /(?:眼前|身旁|遇见)[^。！？]{0,16}(?:流浪者|行人|居民)/u.test(`${card.previousContext || ''} ${card.eventConstraint || ''}`);
  if (frame.reported.length && !knownCurrentPeople) {
    const replayed = String(narrative).split(/[。！？\n]/u).filter((sentence) =>
      /(?:看见|看到|望见|眼前|注意到|捕捉到|旁边|身旁|对面|我(?:看|望)(?:过去|去|向))[^。！？]{0,40}(?:一位|一名|一个)?流浪者/u.test(sentence)
      && !/据说|报告|记录|听说|曾经|当年/u.test(sentence));
    if (replayed.length) issues.push({ code: 'unsupported_direct_observation', severity: 'high',
      message: '旧案例里的流浪者不能被改写成当前房间中正在出现的人物。只可转述案例规则。', details: replayed });
  }
  const wrong = extractCurrentVisualEvidence(narrative).filter(({ text }) => indirect.some((object) => text.includes(object)));
  if (wrong.length) issues.push({ code: 'unsupported_direct_observation', severity: 'high',
    message: `材料中${indirect.join('、')}的内部陈设仅来自口述；不能写成当前亲眼看见、观察到的状态或已经接触。转述可保留，不自行补一场居民对话。`,
    details: wrong.map(({ text }) => text),
  });
  const authority = card.narrativeActionAuthority;
  if (authority?.actionKind === 'observe' && !authority.capabilityIds?.includes('touch-object')) {
    const tactile = extractCurrentVisualEvidence(narrative)
      .filter(({ text }) => {
        // Only the explicitly modal tactile predicate is speculative. Do
        // not let a later guess hide a preceding completed touch or feeling.
        // A later asserted clause must survive an earlier prediction. This
        // is an inspection projection, never an edit or source permission.
        const asserted = text.split(/(?=但(?:是)?|然而|不过|可是|却|然后|随后|接着|于是|同时|并且|又|再)/u)
          .map(part => part.replace(/摸上去(?:应该|估计|大概|也许|想必|或许|可能|会)[^，,。！？；]*/gu, '')).join('');
        return /(?:墙面|墙壁|瓷砖|瓷面|地面|天花板|绳子|绳索|木板|物件)[^。！？]{0,24}(?:触感|手感|摸上去)|(?:触感|手感)[^。！？]{0,20}(?:墙面|墙壁|瓷砖|瓷面|地面|天花板|绳子|绳索|木板|物件|差异)/u.test(asserted);
      });
    if (tactile.length) issues.push({ code: 'unsupported_direct_observation', severity: 'high',
      message: '纯视觉观察不能把未触碰表面的触感写成已经感觉到的事实。', details: tactile.map(({ text }) => text) });
  }
  return issues;
}
