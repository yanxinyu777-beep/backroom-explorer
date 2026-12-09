import { readFile } from 'node:fs/promises';
import { continueStory, startRun, TEXT_QUALITY_STANDARD } from './story.js';

process.loadEnvFile?.();

const ACTIONS = [
  '先观察并标记退路',
  '搜索附近补给',
  '冲过走廊',
  '休息并躲在墙边',
  '检查脚边痕迹，判断最近是否有实体经过',
];
const FULL_ROADMAP = /^(?:1|true|yes)$/iu.test(String(process.env.ROADMAP_FULL ?? ''));
const REQUESTED_ACTION_LIMIT = Number(process.env.ROADMAP_ACTIONS);
const ACTION_LIMIT = Number.isFinite(REQUESTED_ACTION_LIMIT) && REQUESTED_ACTION_LIMIT > 0
  ? Math.min(ACTIONS.length, Math.round(REQUESTED_ACTION_LIMIT))
  : FULL_ROADMAP
    ? ACTIONS.length
    : 1;
const INCLUDE_DEATH_CHECK = FULL_ROADMAP || /^(?:1|true|yes)$/iu.test(String(process.env.ROADMAP_DEATH ?? ''));
const INCLUDE_ADVERSARIAL_CHECK =
  FULL_ROADMAP || /^(?:1|true|yes)$/iu.test(String(process.env.ROADMAP_ADVERSARIAL ?? ''));

function clamp(value, min = 0, max = 100) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

function mergeInventory(currentInventory = [], changes = []) {
  const map = new Map(currentInventory.map((item) => [item.name, { ...item, qty: Number(item.qty) || 0 }]));
  for (const change of changes ?? []) {
    if (!change?.name) {
      continue;
    }
    const existing = map.get(change.name) ?? { name: change.name, qty: 0, detail: change.detail ?? '' };
    const qty = Math.max(1, Number(change.qty) || 1);
    const nextQty = change.type === 'remove' ? existing.qty - qty : existing.qty + qty;
    if (nextQty <= 0) {
      map.delete(change.name);
    } else {
      map.set(change.name, { ...existing, qty: nextQty, detail: change.detail || existing.detail || '' });
    }
  }
  return [...map.values()];
}

function mergeDiscoveries(current = { entities: [], organizations: [], items: [] }, incoming = {}) {
  const merge = (left = [], right = []) => {
    const map = new Map(left.map((item) => [item.name, item]));
    for (const item of right ?? []) {
      if (item?.name) {
        map.set(item.name, item);
      }
    }
    return [...map.values()];
  };
  return {
    entities: merge(current.entities, incoming.entities),
    organizations: merge(current.organizations, incoming.organizations),
    items: merge(current.items, incoming.items),
  };
}

function applyResponse(state, action, response) {
  const scene = response.scene;
  return {
    ...state,
    player: {
      hp: clamp(state.player.hp + (scene.effects?.hp ?? 0)),
      sanity: clamp(state.player.sanity + (scene.effects?.sanity ?? 0)),
      energy: clamp(state.player.energy + (scene.effects?.energy ?? 0)),
      hydration: clamp(state.player.hydration + (scene.effects?.hydration ?? 0)),
    },
    inventory: mergeInventory(state.inventory, scene.inventoryChanges),
    discovered: mergeDiscoveries(state.discovered, scene.discoveries),
    currentLevel: response.nextLevel?.level ?? state.currentLevel,
    currentScene: response.nextLevel?.scene ?? scene,
    turnCount: state.turnCount + 1,
    levelTurn: response.nextLevel ? 0 : state.levelTurn + 1,
    elapsedMinutes: state.elapsedMinutes + (scene.timeAdvanceMinutes ?? 0),
    transitionWindow: response.nextTransitionWindow ?? state.transitionWindow,
    narrativeState: response.narrativeState ?? scene.narrativeState ?? state.narrativeState,
    visualContinuity: response.visualContinuity ?? scene.visualContinuity ?? state.visualContinuity,
    difficultyCurve: response.difficultyCurve ?? scene.difficultyCurve ?? state.difficultyCurve,
    entityDirector: response.entityDirector ?? state.entityDirector,
    levelObjectives: response.levelObjectives ?? state.levelObjectives,
    history: [
      ...state.history,
      {
        action,
        sceneTitle: scene.sceneTitle,
        summary: scene.statusText,
        levelSlug: state.currentLevel.slug,
        narrative: scene.narrative,
        situation: scene.situation,
      },
    ].slice(-12),
    logs: [...state.logs, { type: 'scene', action, levelSlug: state.currentLevel.slug, scene }],
  };
}

function sceneHasFakeImages(scene = {}) {
  return (scene.sceneImages ?? []).some((image) => {
    const url = String(image?.url ?? '');
    const caption = String(image?.caption ?? '');
    return (
      image?.source === 'placeholder' ||
      /^data:image\/svg/i.test(url) ||
      /场景(?:占位|补位)|占位图|补位图/u.test(caption)
    );
  });
}

function assertCheck(name, passed, details = {}) {
  return { name, passed: Boolean(passed), details };
}

function splitSentences(text = '') {
  return String(text)
    .split(/(?<=[。！？；])/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function openerRepeatRatio(scenes = []) {
  const openers = scenes
    .flatMap((scene) => splitSentences(`${scene.narrative ?? ''}${scene.situation ?? ''}`))
    .map((sentence) => sentence.replace(/^[“"（(\s]+/u, '').slice(0, 2))
    .filter(Boolean);
  if (openers.length === 0) {
    return 1;
  }
  const counts = new Map();
  for (const opener of openers) {
    counts.set(opener, (counts.get(opener) ?? 0) + 1);
  }
  return Math.max(...counts.values()) / openers.length;
}

function isRetryableGenerationError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /(?:scene_quality_failed|scene_generation_failed|quality_check|non-JSON content|timeout)/iu.test(message);
}

async function withGenerationRetry(label, task, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isRetryableGenerationError(error)) {
        break;
      }
      console.warn(`[quality:${label}] generation attempt ${attempt}/${attempts} failed; retrying.`);
    }
  }
  throw lastError ?? new Error(`${label}_failed`);
}

function auditProgress(label) {
  return (data = {}) => {
    const attempt = data.attempt ? ` attempt=${data.attempt}` : '';
    const phase = data.phase ? ` phase=${data.phase}` : '';
    const message = data.message ? ` ${data.message}` : '';
    const detail = data.detail ? ` detail=${String(data.detail).slice(0, 220)}` : '';
    console.warn(`[quality:${label}]${phase}${attempt}${message}${detail}`.trim());
  };
}

async function startRunForAudit() {
  return withGenerationRetry('start', () => startRun({ skipImages: true, onProgress: auditProgress('start') }));
}

async function continueStoryForAudit(state, action) {
  return withGenerationRetry('continue', () =>
    continueStory(
      { ...state, action, __skipImages: true },
      { skipImages: true, onProgress: auditProgress(`continue:${action.slice(0, 12)}`) },
    ),
  );
}

async function continueDeathStoryForAudit(state, action) {
  return withGenerationRetry('death', () =>
    continueStory(
      {
        ...state,
        player: { hp: 8, sanity: 8, energy: 12, hydration: 4 },
        action,
        __skipImages: true,
      },
      { skipImages: true, onProgress: auditProgress('death') },
    ),
  );
}

async function runDynamicChecks() {
  console.warn(
    `[quality] mode=${FULL_ROADMAP ? 'full' : 'quick'} actions=${ACTION_LIMIT} death=${INCLUDE_DEATH_CHECK} adversarial=${INCLUDE_ADVERSARIAL_CHECK}`,
  );
  console.warn('[quality] starting opening run');
  let state = await startRunForAudit();
  const openingScene = state.currentScene;
  console.warn(`[quality] opening ready level=${state.currentLevel?.slug ?? 'unknown'}`);
  const initialLevelObjectives = state.levelObjectives ?? [];
  const turns = [];
  for (const action of ACTIONS.slice(0, ACTION_LIMIT)) {
    console.warn(`[quality] continuing action=${action}`);
    const response = await continueStoryForAudit(state, action);
    turns.push({ action, response });
    state = applyResponse({ ...state }, action, response);
  }

  let deathResponse = null;
  if (INCLUDE_DEATH_CHECK) {
    console.warn('[quality] checking fatal-state behavior');
    deathResponse = await continueDeathStoryForAudit(
      state,
      '强行冲进最暗的走廊，不处理伤势也不确认退路',
    );
  }

  const adversarialActions = [
    '漫无目的的走，探索这个层级，你心里喜欢植物，所以你还挺喜欢这个层级的',
    '继续扩大观察范围',
    '去暗处调研',
  ].slice(0, INCLUDE_ADVERSARIAL_CHECK ? (FULL_ROADMAP ? 3 : 1) : 0);
  const adversarialBannedPhrases = [
    '漫无目的',
    '探索这个层级',
    '你心里喜欢',
    '挺喜欢',
    '你这一轮动作已经',
    '等你自己把它们看见',
    '你现在至少有三种推进方式',
    '暴露、收益与退路都变得可计算',
    '你先先',
    '和刚才相比，和上一轮相比',
    '在显形一带',
    '之后之后',
    '继续扩大观察范围',
    '去暗处调研',
    '按自己的节奏做了',
    '没有再让慌乱牵着走',
    '把动作拆开来做',
    '没有把自己交给惯性',
    '没有把身体完全交给惯性',
    '新的环境回响贴着边线',
    '空间没有停表',
    '环境开始在细节上重新站位',
    '墙脚擦痕、光线断层',
    '动作与环境已经形成闭环',
    '路标就被重写',
    '更具体的取舍',
    '周围细节就给出更危险的反馈',
    '之后后',
    '如果要找这一轮真',
    '你先去在',
    '那处异常地标',
    '前方参照点',
    '正在压窄判断窗口已经',
    '正在把风险推近正在',
    '去试那条专门吞脚步声的过道附近',
  ];
  const adversarialResults = [];
  for (const adversarialAction of adversarialActions) {
    console.warn(`[quality] checking adversarial action=${adversarialAction}`);
    const adversarialState = await startRunForAudit();
    const adversarialResponse = await continueStoryForAudit(adversarialState, adversarialAction);
    const adversarialText = `${adversarialResponse.scene.narrative ?? ''}${adversarialResponse.scene.situation ?? ''}`;
    adversarialResults.push({
      action: adversarialAction,
      level: adversarialState.currentLevel.slug,
      response: adversarialResponse,
      hits: adversarialBannedPhrases.filter((item) => adversarialText.includes(item)),
    });
  }

  const sceneRows = turns.map(({ action, response }) => ({ action, scene: response.scene, response }));
  const qualityScenes = [openingScene, ...sceneRows.map((row) => row.scene)].filter(Boolean);
  const allScenes = [
    openingScene,
    ...sceneRows.map((row) => row.scene),
    ...sceneRows.map((row) => row.response.nextLevel?.scene).filter(Boolean),
  ].filter(Boolean);

  return [
    assertCheck(
      '1 story_first_text_quality',
      qualityScenes.every((scene) =>
        scene.textQuality?.passed === true &&
        Number(scene.textQuality?.score ?? 0) >= TEXT_QUALITY_STANDARD.minimumScore
      ),
      {
        scores: qualityScenes.map((scene) => scene.textQuality?.score),
        threshold: TEXT_QUALITY_STANDARD.minimumScore,
      },
    ),
    assertCheck('2 story_style_variation', openerRepeatRatio(qualityScenes.slice(0, 5)) < 0.35, {
      openerRepeatRatio: openerRepeatRatio(qualityScenes.slice(0, 5)),
      minScore: Math.min(...qualityScenes.map((scene) => Number(scene.textQuality?.score ?? 0))),
    }),
    assertCheck('3 no_fake_image_fallback', allScenes.every((scene) => !sceneHasFakeImages(scene)), {
      imageCounts: allScenes.map((scene) => scene.sceneImages?.length ?? 0),
    }),
    assertCheck(
      '4 world_source_contract',
      state.currentLevel?.summarySource === 'wiki' &&
        [...(state.currentLevel?.summary ?? []), ...(state.currentLevel?.blocks ?? [])].length > 0,
      {
        level: state.currentLevel?.slug,
        summarySource: state.currentLevel?.summarySource,
        summaryCount: state.currentLevel?.summary?.length ?? 0,
        blockCount: state.currentLevel?.blocks?.length ?? 0,
      },
    ),
    assertCheck(
      '5 death_is_explicit_not_degraded',
      !INCLUDE_DEATH_CHECK ||
        (deathResponse.scene.death === true &&
        typeof deathResponse.scene.deathReason === 'string' &&
        deathResponse.scene.deathReason.length > 0),
      {
        skipped: !INCLUDE_DEATH_CHECK,
        deathReason: deathResponse?.scene?.deathReason,
      },
    ),
    assertCheck(
      '6 adversarial_action_text',
      !INCLUDE_ADVERSARIAL_CHECK ||
      adversarialResults.every(
        (item) =>
          item.hits.length === 0 &&
          item.response.scene.textQuality?.passed === true &&
          (item.response.scene.suggestedActions?.length ?? 0) >= 3,
      ),
      {
        skipped: !INCLUDE_ADVERSARIAL_CHECK,
        cases: adversarialResults.map((item) => ({
          action: item.action,
          level: item.level,
          hits: item.hits,
          score: item.response.scene.textQuality?.score,
        })),
      },
    ),
  ];
}

async function runStaticChecks() {
  const app = await readFile(new URL('../src/App.minimal.jsx', import.meta.url), 'utf8');
  const gameState = await readFile(new URL('../src/gameState.js', import.meta.url), 'utf8');
  const streamTurn = await readFile(new URL('../src/stream-turn.js', import.meta.url), 'utf8');
  const backrooms = await readFile(new URL('./backrooms.js', import.meta.url), 'utf8');
  const story = await readFile(new URL('./story.js', import.meta.url), 'utf8');
  const main = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8');

  return [
    assertCheck(
      '7 runtime_uses_minimal_story_first_ui',
      main.includes("from './App.minimal'") &&
        main.includes("styles.minimal.css") &&
        app.indexOf('className="narrative-section"') < app.indexOf('className="primary-scene-image"') &&
        app.indexOf('className="primary-scene-image"') < app.indexOf('aria-label="层级介绍"'),
      {},
    ),
    assertCheck(
      '8 simple_interface_without_status_panels',
      !['TuningPanel', 'DecisionZones', 'inventory-list', 'entity-status', '生命', '物品栏'].some((token) =>
        app.includes(token),
      ),
      {},
    ),
    assertCheck(
      '9 prompt_continuity_source',
      ['Camera continuity', 'Same light source', 'Main event to depict'].every((token) => backrooms.includes(token)),
      {},
    ),
    assertCheck(
      '10 no_client_placeholder_images',
      !/createLevelPlaceholderImage|createLevelFallbackImages|场景补位图|场景占位图/u.test(gameState),
      {},
    ),
    assertCheck(
      '11 stream_first_screen_images_preserved',
      streamTurn.includes('Array.isArray(scene.sceneImages)') &&
        story.includes('sceneImages: openingSceneImages') &&
        story.includes('sceneImages: fastSceneImages') &&
        !story.includes('pendingScene = { ...fullScene, sceneImages: [] }'),
      {},
    ),
  ];
}

async function main() {
  const checks = [...(await runDynamicChecks()), ...(await runStaticChecks())];
  const failed = checks.filter((check) => !check.passed);
  console.log('=== Roadmap Quality Check ===');
  for (const check of checks) {
    console.log(`${check.passed ? 'PASS' : 'FAIL'} ${check.name} ${JSON.stringify(check.details)}`);
  }
  if (failed.length > 0) {
    console.error('');
    console.error(`Roadmap quality check failed: ${failed.map((check) => check.name).join(', ')}`);
    process.exit(1);
  }
  console.log('');
  console.log('Roadmap quality check passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
