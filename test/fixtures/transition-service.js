// Synthetic server-orchestration fixtures only. These are not production
// prose, source truth, image approvals or evidence of literary acceptance.
import { LORE_SOURCE_VERSION } from '../../server/lore-source.js';

export function transitionFixtureLevel(slug = 'level-9000', label = 'Level 9000') {
  const description = `${label}呈现为白色瓷砖铺成的房间，墙壁与地面都铺有方形瓷砖。室内照明均匀，墙面可以直接观察。`;
  return {
    slug, label, title: label, alias: '隔离编排测试房间',
    summary: [description], blocks: [description],
    levelIntro: [description], visualPrompt: 'empty white tiled room',
    sourceContract: { evidence: [description], spatialAnchors: ['白色瓷砖', '墙壁'],
      visualCues: ['白色瓷砖'], operableObjects: ['墙壁'], pathObjects: [],
      allowedItems: [], entities: [], hazards: [] },
    loreSource: { version: LORE_SOURCE_VERSION, entries: [{ section: ['描述'], text: description }],
      chars: description.length, truncated: false },
    entities: [], hazards: [], items: [], openingActions: ['观察白色瓷砖'],
  };
}

export function transitionFixtureState() {
  const currentLevel = transitionFixtureLevel();
  return {
    runId: 'isolated-transition-run', currentLevel,
    currentScene: { narrative: '已经结算且必须保留的上一回合。', situation: '仍在原层。',
      statusText: '原层行动已结算', sceneImages: [{ id: 'retained-image' }], death: false },
    player: { hp: 81, sanity: 76, energy: 65, hydration: 54 },
    inventory: [{ id: 'known-water', name: '杏仁水', quantity: 1 }],
    characterMemories: [{ id: 'M1', text: '我想起切入前，下班后在出租屋吃过一顿凉饭。' }],
    turnCount: 6, levelTurn: 4, elapsedMinutes: 120,
    transitionWindow: { soft: 1, hard: 1 },
    visitedLevels: [{ slug: currentLevel.slug, title: currentLevel.title, visits: 1 }],
    history: [{ turn: 6, action: '观察白色瓷砖', outcome: '原行动已完成' }],
    logs: [{ turn: 6, text: '保留日志' }],
    discovered: { entities: [], organizations: [], items: [] },
    action: '观察白色瓷砖',
  };
}

export function withPendingTransition(state = transitionFixtureState()) {
  return { ...state, pendingTransition: {
    version: 2, fromLevel: state.currentLevel,
    toLevel: transitionFixtureLevel('level-9001', 'Level 9001'),
    awaitingEntry: true, transitionHint: '等待明确点击进入', nextTransitionWindow: { soft: 3, hard: 5 },
  } };
}

export function transitionGeneratedScene(overrides = {}) {
  return {
    narrative: '隔离编排候选正文，不用作文字质量或文学性验收。', situation: '隔离测试状态。',
    statusText: '模拟生成已完成', primaryAnomaly: '', suggestedActions: ['观察墙壁', '观察地面', '停在原处'],
    effects: { hp: 0, sanity: 0, energy: 0, hydration: 0 },
    feedbackSummary: '模拟动作反馈', temporaryAnchor: '白色瓷砖',
    inventoryChanges: [], discoveries: { entities: [], organizations: [], items: [] },
    ...overrides,
  };
}
