import { buildKnowledgeFrame, formatKnowledgeFrame, hasProceduralKnowledgeCondition, hasCircumstantialTimeCondition, isInvariantTimeFact, partitionKnowledgeUnits, partitionKnowledgeSentences } from './knowledge-frame.js';
import { chooseNarrativeFacts } from './fact-selection.js';

// The archive describes many possible visits. A prose input must describe one.
// Keep full source facts on the card for validation, UI and later turns. Only
// withhold optional scene-setting whose time/viewpoint has not been reached.
export function selectWritingEvidence(facts = [], card = {}, { maxFacts = 18 } = {}) {
  const established = `${card.previousContext || ''} ${card.eventConstraint || ''}`;
  const night = /(?:此刻|现在|当前|已经|正值|进入|到了|天色)[^。；]{0,6}(?:夜晚|夜间|深夜|午夜|天黑)|夜幕已降临/u.test(established);
  const day = /(?:此刻|现在|当前|已经|正值|进入|到了)[^。；]{0,6}(?:白天|白日|正午|清晨)/u.test(established);
  const current = [];
  const withheld = [];
  for (const raw of facts.flatMap(partitionKnowledgeUnits)) {
    const fact = String(raw || '').trim();
    if (!fact) continue;
    if (/^(?:资源|資源|生存难度|生存難度)[：:]\s*\d/u.test(fact)) { withheld.push(fact); continue; }
    // A later witness does not fulfill the procedure at the start of this
    // unit. Keep the original rule in the archive, off the current scenery.
    if (hasProceduralKnowledgeCondition(fact)) { withheld.push(fact); continue; }
    // Keep the attribution attached to every outcome in a reported episode.
    // Splitting “有人报告…此后他们…” promoted the latter sentence to a
    // directly observable environment fact and replayed an old case as an NPC.
    if (buildKnowledgeFrame([fact]).reported.length) { current.push(fact); continue; }
    // Possible perception-list examples are not events settled this turn.
    // Keep their full parent context off the scene-setting packet, including
    // on first arrival; the untouched archive remains available to validation.
    if (/(?:幻觉|错觉).{0,35}(?:包括|如下|以下)/u.test(fact)) { withheld.push(fact); continue; }
    // Source collectors often store a whole paragraph as one fact. Feeding
    // that paragraph to a small model makes it copy the paragraph and then
    // circle it for 700 characters. Split it into atomic, inspectable facts;
    // a leading entry/time condition still scopes the entire source block.
    const sentences = partitionKnowledgeSentences(fact, { preserveLeadingCondition: false });
    const blockHypothetical = /^(?:若(?!干)|如果|假如|一旦|当|倘若|仅当|仅在|只在|除非)[^。]{0,180}(?:[，,]|则|会|将|可|能够|可以)/u.test(fact)
      || hasCircumstantialTimeCondition(fact);
    // An arrival paragraph often begins with the route condition and then
    // describes the place after arrival.  On the first turn that condition is
    // already satisfied: keep the later physical sentences, while the
    // conditional route sentence itself is still withheld below.
    // First entry fulfills arrival, not every optional condition in a page.
    // "若警报响起…来到地下" still requires an actual alarm. Only an explicit
    // entry/切入 route may donate physical sentences AFTER that route.
    const reachedArrival = card.isFirstEntry === true
      && /^(?:若|如果|假如|当|倘若)[^。]{0,100}(?:从[^。]{0,40}(?:落入|切入)|切入(?:该|本|此)?层级|进入(?:该|本|此)?层级)[^。]{0,80}(?:来到|抵达|出现在|进入|落入)/u.test(sentences[0] || '');
    const blockTemporal = /^(?:天色.{0,8}(?:暗|昏)|入夜|夜间|夜晚|白天|白日|黎明|黄昏|午夜|天黑)/u.test(fact);
    const blockMixedTime = /夜间|夜晚|午夜|天黑/u.test(fact) && /白天|白日|昼夜|黎明|黄昏/u.test(fact);
    const blockReachedTime = !blockMixedTime && (night && /夜间|夜晚|午夜|天黑|天色.{0,6}(?:暗|昏)|入夜/u.test(fact)
      || day && /白天|白日|黎明/u.test(fact));
    const blockViewpoint = /^(?:若是沿[^。]{0,60}|从[^。]{0,12}(?:内部|亭内|室内)向|站在[^。]{0,12}(?:亭内|室内|屋内))/u.test(fact);
    const moved = card.narrativeActionAuthority?.canRelocate === true;
    const target = card.actionResolution?.target || String(card.action || '').replace(/^(?:进入|穿过|走进|抵达)/u, '');
    const reachedPlace = moved && target.length >= 2 && fact.includes(target) && /进入|穿过|走进|抵达/u.test(card.action || '');
    for (const sentence of sentences) {
      // Do not strip safety conditions, costs, negations or uncertain claims.
      const rule = /必须|禁止|严禁|不得|请勿|危险|风险|致命|死亡|伤害|受伤|迷失|迷路|溺(?:水|亡|死)|失温|烫伤|灼伤|坠落|否则/u.test(sentence);
      const temporal = !isInvariantTimeFact(sentence) && /夜间|白天|白日|昼夜|黎明|黄昏|午夜|天黑|天色.{0,6}(?:暗|昏)|入夜/u.test(sentence);
      const mixed = /夜间|夜晚|午夜|天黑/u.test(sentence) && /白天|白日|昼夜|黎明|黄昏/u.test(sentence);
      const hypothetical = /^(?:若(?!干)|如果|假如|一旦|当|倘若|仅当|仅在|只在|除非)[^。]{0,180}(?:[，,]|则|会|将|可|能够|可以)/u.test(sentence)
        || hasCircumstantialTimeCondition(sentence);
      const reachedTime = !mixed && (night && /夜间|夜晚|午夜|天黑|天色.{0,6}(?:暗|昏)|入夜/u.test(sentence) || day && /白天|白日|黎明/u.test(sentence));
      const viewpoint = sentence.match(/(?:若是沿[^。]{0,60}|从[^。]{0,12}(?:内部|亭内|室内)向|站在[^。]{0,12}(?:亭内|室内|屋内))/u);
      const sentenceReachedPlace = moved && target.length >= 2 && sentence.includes(target) && /进入|穿过|走进|抵达/u.test(card.action || '');
      const blockUnreached = blockHypothetical && !reachedArrival || blockTemporal && !blockReachedTime || blockViewpoint && !reachedPlace;
      // Uncertainty does not satisfy a trigger or make another viewpoint
      // reachable. Keep complete safety instructions, with their conditions,
      // but withhold optional scenery until its trigger/place is established.
      if (!rule && (blockUnreached || hypothetical || temporal && !reachedTime || viewpoint && !sentenceReachedPlace)) withheld.push(sentence);
      else current.push(sentence);
    }
  }
  if (current.length <= maxFacts) return { facts: current, withheld };
  // Keep the action-relevant sentences, but reserve room for a different
  // sensory/rule family later in the article. Taking the first ten matching
  // pool/room sentences erased Level 37's defining sound behaviour and left
  // the writer no event-like material beyond static white tiles.
  const chosen = chooseNarrativeFacts(
    current,
    `${card.action || ''} ${card.actionResolution?.target || ''}`,
    { count: maxFacts, chars: 4000 },
  ).facts;
  const selected = new Set(chosen);
  return {
    facts: current.filter((fact) => selected.has(fact)),
    withheld: [...withheld, ...current.filter((fact) => !selected.has(fact))],
  };
}

export function formatWritingEvidence(card) {
  return formatKnowledgeFrame(selectWritingEvidence(card.levelFacts?.allowedFacts ?? [], card).facts);
}
