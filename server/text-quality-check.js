import { continueStory, startRun, TEXT_QUALITY_STANDARD } from './story.js';

process.loadEnvFile?.();

const ACTION_POOL = [
  '贴着墙观察门缝和地面反光，标记退路',
  '沿较暗边线慢慢搜索可携带补给',
  '停下倾听远处动静，再确认可疑拐角',
  '先检查附近容器，再回头核对退路标记',
  '避开正前方异响，从侧路试探推进',
  '先收束动作和呼吸，再观察灯光变化',
  '检查脚边痕迹，判断最近是否有实体经过',
  '优先确认高处和深处的异常反光，再决定前进方向',
];

function normalizeSentenceKey(text = '') {
  return String(text ?? '')
    .replace(/\s+/g, '')
    .replace(/[，。！？；：“”"'（）()\[\]【】、,.!?;:]/g, '')
    .toLowerCase();
}

function firstSentence(text = '') {
  const source = String(text ?? '').trim();
  if (!source) {
    return '';
  }
  const parts = source.split(/[。！？!?]/);
  return (parts[0] ?? '').trim();
}

function hasObjectiveLeak(text = '') {
  const value = String(text ?? '').trim();
  if (!value) {
    return false;
  }
  return [
    /^Level\s*[A-Z0-9.\-]+/iu,
    /(?:理论上|据记录|根据记录|据统计|文档显示|报告显示)/u,
    /^(?:一?具有|表现为|其环境|其正中|构成实质意义上的)/u,
    /^(?:我|我们|余|吾).{0,120}/u,
    /(?:日志|拍下|照片后|写这篇|记录表|实验记录|观测记录)/u,
    /(?:根据观测|观测显示|通常会|一定量|星罗棋布|自身速度|下一站|十分钟后|击败)/u,
    /(?:通常情况下|在本层|在该层|本层遇到)/u,
    /(?:始终处于|恒定的大气条件|大气条件下)/u,
    /(?:流浪者|事故|遇难|报纸|未出生|时间线)/u,
    /(?:进入方式|离开方式|生存难度|基地|前哨站|主要区域)/u,
    /(?:\d{4}\s*[~\-至]\s*\d{4}|[0-9]{2,4}\s*(?:年|月|日|次|条))/u,
  ].some((pattern) => pattern.test(value));
}

function hasDirtyLeak(text = '') {
  const value = String(text ?? '').trim();
  if (!value) {
    return false;
  }
  return [
    /(?:import\s+|from\s+['"]|className|props|useEffect|React|组件一同引入|旧版的红色边框色)/iu,
    /(?:help me|今天刚跟朋友来北京|我被困在北京地下了|古明地恋和我结婚吧)/iu,
    /(?:\[.{0,12}\/.{0,12}\/.{0,12}\]|论坛|聊天记录|用户评论|标题党|转发|楼主)/u,
    /(?:http:\/\/|https:\/\/|www\.|wikidot|docs\.)/iu,
    /(?:<script|<\/|function\s*\(|=>\s*\{|npm\s+run|node\s+server)/u,
  ].some((pattern) => pattern.test(value));
}

function isBrokenSuggestedAction(action = '') {
  const value = String(action ?? '')
    .trim()
    .replace(/^(?:你(?:可以|可|要|应当|最好)?(?:选择|尝试|先|继续|去)?|可以|可直接|可|选择|尝试|先|继续|去)\s*/u, '')
    .trim();
  if (!value) {
    return true;
  }
  if (value.length < 8 || value.length > 20) {
    return true;
  }
  if (/[。！？；]/u.test(value)) {
    return true;
  }
  if (/(?:在前面的?.{0,12}在前面的?|附近在前面的?)/u.test(value)) {
    return true;
  }
  if (/(?:继续探索|寻找线索|观察周围|探索周围|四处看看|继续前进|向前走|往前走|离开这里|随便看看|等待一下)$/u.test(value)) {
    return true;
  }
  if (/^(?:继续|寻找|观察|查看|看看|前进|后退)$/u.test(value)) {
    return true;
  }
  if (/^(?:你|玩家|可|可以|选择|尝试)/u.test(value)) {
    return true;
  }
  if (/(?:是否|以及|并且|然后|之后|并|再|和|与|或|在|于|向|往|到|的|了|着|最|更|不)$/u.test(value)) {
    return true;
  }
  if (!/(?:检查|标记|绕开|避开|退到|退回|贴|靠近|敲|听|照|拉|推|撬|翻|取|喝|丢|停在|沿|进入|穿过|守住|试探|记录|对比|摸|盯住|刻下|钻过|确认|捞取|挪到)/u.test(value)) {
    return true;
  }
  return false;
}

function clamp(value, min = 0, max = 100) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

function mergeInventory(current = [], changes = []) {
  const map = new Map(current.map((item) => [item.name, { ...item, qty: Number(item.qty) || 0 }]));
  for (const change of changes ?? []) {
    if (!change?.name) {
      continue;
    }
    const qty = Math.max(1, Number(change.qty) || 1);
    const existing = map.get(change.name) ?? { name: change.name, qty: 0, detail: change.detail || '' };
    const nextQty = change.type === 'remove' ? existing.qty - qty : existing.qty + qty;
    if (nextQty <= 0) {
      map.delete(change.name);
      continue;
    }
    map.set(change.name, {
      ...existing,
      qty: nextQty,
      detail: change.detail || existing.detail || '',
    });
  }
  return [...map.values()];
}

function mergeDiscoveryGroup(current = [], incoming = []) {
  const map = new Map(current.map((item) => [item.name, item]));
  for (const item of incoming ?? []) {
    if (!item?.name) {
      continue;
    }
    map.set(item.name, {
      name: item.name,
      detail: item.detail || map.get(item.name)?.detail || '',
    });
  }
  return [...map.values()];
}

function mergeDiscoveries(current = {}, incoming = {}) {
  return {
    entities: mergeDiscoveryGroup(current.entities, incoming.entities),
    organizations: mergeDiscoveryGroup(current.organizations, incoming.organizations),
    items: mergeDiscoveryGroup(current.items, incoming.items),
  };
}

function touchVisitedLevels(current = [], level = null) {
  if (!level?.slug) {
    return current;
  }
  const index = current.findIndex((entry) => entry.slug === level.slug);
  if (index >= 0) {
    return current.map((entry, idx) => (idx === index ? { ...entry, visits: (entry.visits ?? 0) + 1 } : entry));
  }
  return [...current, { slug: level.slug, title: level.title, visits: 1 }];
}

function applyTurnForAudit(save, action, response) {
  const scene = response.scene;
  const nextPlayer = {
    hp: clamp(save.player.hp + (scene.effects?.hp ?? 0)),
    sanity: clamp(save.player.sanity + (scene.effects?.sanity ?? 0)),
    energy: clamp(save.player.energy + (scene.effects?.energy ?? 0)),
    hydration: clamp(save.player.hydration + (scene.effects?.hydration ?? 0)),
  };

  const nextLogs = [
    ...(save.logs ?? []),
    {
      id: crypto.randomUUID(),
      type: 'scene',
      createdAt: new Date().toISOString(),
      levelSlug: save.currentLevel.slug,
      action,
      scene,
    },
  ];

  const nextSave = {
    ...save,
    player: nextPlayer,
    inventory: mergeInventory(save.inventory, scene.inventoryChanges),
    discovered: mergeDiscoveries(save.discovered, scene.discoveries),
    history: [
      ...(save.history ?? []),
      {
        action,
        sceneTitle: scene.sceneTitle,
        summary: scene.statusText,
        levelSlug: save.currentLevel.slug,
        narrative: scene.narrative,
        situation: scene.situation,
      },
    ].slice(-12),
    logs: nextLogs,
    elapsedMinutes: (save.elapsedMinutes ?? 0) + (scene.timeAdvanceMinutes ?? 0),
    turnCount: (save.turnCount ?? 0) + 1,
    levelTurn: (save.levelTurn ?? 0) + 1,
    transitionWindow: response.nextTransitionWindow ?? save.transitionWindow,
    narrativeState: response.narrativeState ?? scene.narrativeState ?? save.narrativeState ?? null,
    visualContinuity: response.visualContinuity ?? scene.visualContinuity ?? save.visualContinuity ?? null,
    difficultyCurve: response.difficultyCurve ?? scene.difficultyCurve ?? save.difficultyCurve ?? null,
    entityDirector: response.entityDirector ?? save.entityDirector ?? null,
    levelObjectives: response.levelObjectives ?? save.levelObjectives ?? [],
    currentScene: scene,
    __skipImages: true,
  };

  if (response.nextLevel) {
    return {
      ...nextSave,
      currentLevel: response.nextLevel.level,
      currentScene: response.nextLevel.scene,
      levelTurn: 0,
      visitedLevels: touchVisitedLevels(save.visitedLevels, response.nextLevel.level),
      logs: [
        ...nextLogs,
        {
          id: crypto.randomUUID(),
          type: 'transition',
          createdAt: new Date().toISOString(),
          from: save.currentLevel.title,
          to: response.nextLevel.level.title,
          text: response.nextLevel.scene.narrative,
        },
      ],
    };
  }

  return nextSave;
}

async function main() {
  let state = await startRun({ skipImages: true });
  state.__skipImages = true;

  const reports = [];
  const rounds = Math.max(1, Math.min(24, Number(process.env.QUALITY_ROUNDS) || 12));
  for (let turn = 0; turn < rounds; turn += 1) {
    const action = ACTION_POOL[turn % ACTION_POOL.length];
    const response = await continueStory(
      {
        ...state,
        action,
        __skipImages: true,
      },
      { skipImages: true },
    );

    const quality = response.scene?.textQuality ?? { score: 0, passed: false, failed: ['unknown'] };
    reports.push({
      turn: turn + 1,
      level: state.currentLevel?.slug ?? 'unknown',
      score: quality.score ?? 0,
      passed: Boolean(quality.passed),
      standardV3Strict: Boolean(
        quality.metrics?.standardStrict ??
        quality.metrics?.standardV3Strict ??
        quality.metrics?.standardV3?.hasStandardV3Fields
      ),
      failed: quality.failed ?? [],
      narrativeLength: quality.metrics?.narrativeLength ?? 0,
      situationLength: quality.metrics?.situationLength ?? 0,
      objectiveLeak: hasDirtyLeak(response.scene?.narrative) || hasDirtyLeak(response.scene?.situation),
      brokenActions: (response.scene?.suggestedActions ?? []).filter((item) => isBrokenSuggestedAction(item)).length,
      narrativePreview: firstSentence(response.scene?.narrative ?? ''),
      situationPreview: firstSentence(response.scene?.situation ?? ''),
    });

    state = applyTurnForAudit(state, action, response);
    if (response.scene?.death) {
      state = await startRun({ skipImages: true });
      state.__skipImages = true;
    }
  }

  const scores = reports.map((entry) => entry.score);
  const averageScore = scores.reduce((sum, score) => sum + score, 0) / Math.max(1, scores.length);
  const minimumScore = Math.min(...scores);
  const failedTurns = reports.filter(
    (entry) => !entry.standardV3Strict || entry.score < TEXT_QUALITY_STANDARD.minimumScore,
  );
  const strictFailTurns = reports.filter((entry) => !entry.standardV3Strict);
  const softGateWarnTurns = reports.filter((entry) => !entry.passed && entry.standardV3Strict);
  const objectiveLeakTurns = reports.filter((entry) => entry.objectiveLeak);
  const brokenActionTurns = reports.filter((entry) => entry.brokenActions > 0);

  const openingSamples = [];
  const openingLeakSamples = [];
  const openingRuns = Math.max(1, Math.min(12, Number(process.env.QUALITY_OPENING_RUNS) || 5));
  for (let i = 0; i < openingRuns; i += 1) {
    const openingState = await startRun({ skipImages: true });
    const opening = firstSentence(openingState?.currentScene?.narrative ?? '');
    openingSamples.push(opening);
    openingLeakSamples.push(hasDirtyLeak(openingState?.currentScene?.narrative ?? ''));
  }
  const openingUnique = new Set(openingSamples.map((item) => normalizeSentenceKey(item)).filter(Boolean)).size;
  const openingMinUnique = Math.ceil(openingRuns * 0.7);
  const openingLeakCount = openingLeakSamples.filter(Boolean).length;

  const firstTurnRuns = Math.max(1, Math.min(12, Number(process.env.QUALITY_FIRST_TURN_RUNS) || 4));
  const firstTurnLeadSamples = [];
  for (let i = 0; i < firstTurnRuns; i += 1) {
    const runState = await startRun({ skipImages: true });
    const res = await continueStory(
      {
        ...runState,
        action: ACTION_POOL[0],
        __skipImages: true,
      },
      { skipImages: true },
    );
    firstTurnLeadSamples.push(firstSentence(res.scene?.narrative ?? ''));
  }
  const firstTurnLeadUnique = new Set(firstTurnLeadSamples.map((item) => normalizeSentenceKey(item)).filter(Boolean)).size;
  const firstTurnLeadMinUnique = Math.ceil(firstTurnRuns * 0.75);

  console.log('=== Text Quality Audit ===');
  console.log(`Rounds: ${reports.length}`);
  console.log(`Average score: ${averageScore.toFixed(2)}`);
  console.log(`Minimum score: ${minimumScore}`);
  console.log(`Threshold: ${TEXT_QUALITY_STANDARD.minimumScore}`);
  console.log(`Strict V3 failures: ${strictFailTurns.length}`);
  console.log(`Soft gate warnings (non-V3): ${softGateWarnTurns.length}`);
  console.log(`Opening first-sentence uniqueness: ${openingUnique}/${openingRuns} (min ${openingMinUnique})`);
  console.log(`Opening objective-leak count: ${openingLeakCount}/${openingRuns}`);
  console.log(`First-turn first-sentence uniqueness: ${firstTurnLeadUnique}/${firstTurnRuns} (min ${firstTurnLeadMinUnique})`);
  console.log(`Objective-leak turns: ${objectiveLeakTurns.length}`);
  console.log(`Broken-action turns: ${brokenActionTurns.length}`);
  console.log('');
  for (const entry of reports) {
    console.log(
      `T${String(entry.turn).padStart(2, '0')} ${entry.level} | score=${entry.score} | strict=${entry.standardV3Strict ? 'Y' : 'N'} | len=${entry.narrativeLength}/${entry.situationLength} | leak=${entry.objectiveLeak ? 'Y' : 'N'} | broken_actions=${entry.brokenActions} | ${entry.passed ? 'PASS' : `FAIL(${entry.failed.join(',')})`}`,
    );
    if (entry.objectiveLeak || entry.brokenActions > 0 || entry.score < TEXT_QUALITY_STANDARD.minimumScore || !entry.passed) {
      console.log(`  N: ${entry.narrativePreview || '<empty>'}`);
      console.log(`  S: ${entry.situationPreview || '<empty>'}`);
    }
  }
  console.log('');
  openingSamples.forEach((sample, idx) => {
    console.log(`OPEN-${idx + 1}: ${sample || '<empty>'}`);
  });
  firstTurnLeadSamples.forEach((sample, idx) => {
    console.log(`TURN1-${idx + 1}: ${sample || '<empty>'}`);
  });

  if (
    averageScore < TEXT_QUALITY_STANDARD.minimumScore ||
    failedTurns.length > 0 ||
    strictFailTurns.length > 0 ||
    openingUnique < openingMinUnique ||
    openingLeakCount > 0 ||
    brokenActionTurns.length > 0 ||
    firstTurnLeadUnique < firstTurnLeadMinUnique
  ) {
    console.error('');
    console.error(
      `Quality audit failed. average=${averageScore.toFixed(2)} failed_turns=${failedTurns.length} strict_fail_turns=${strictFailTurns.length} opening_unique=${openingUnique}/${openingRuns} opening_leak=${openingLeakCount}/${openingRuns} broken_action_turns=${brokenActionTurns.length} first_turn_unique=${firstTurnLeadUnique}/${firstTurnRuns}`,
    );
    process.exit(1);
  }

  console.log('');
  console.log('Quality audit passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
