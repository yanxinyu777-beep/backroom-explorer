/**
 * SceneCard - 统一的场景设计数据结构
 *
 * 职责：
 * 1. 在故事生成前，由程序根据玩家行动和层级事实构建
 * 2. 文本模型根据 SceneCard 写正文
 * 3. 图片系统根据 visualBeats 生成三张图
 * 4. 界面将图片插入对应段落
 */

import { buildSingleScenePrompt } from '../narrative/scene-blocks.js';

/**
 * 构建场景卡片
 * @param {Object} options
 * @param {string} options.levelSlug - 层级标识
 * @param {string} options.action - 玩家行动描述
 * @param {string} options.result - 行动结果
 * @param {string} options.cost - 代价（如"噪声上升"）
 * @param {string} options.newPressure - 新压力
 * @param {string} options.previousContext - 前情摘要
 * @param {string} options.motif - 本回合核心意象
 * @param {Object} options.levelFacts - 层级事实
 * @returns {SceneCard}
 */
export function buildSceneCard({
  levelSlug,
  action,
  result,
  cost = '',
  newPressure = '',
  previousContext = '',
  motif = '',
  levelFacts = {},
  oldHook = '',
  resolvedHook = '',
  newFact = '',
  authorizedConsequence = '',
  newQuestion = '',
  forbiddenTerms = [],
  authorizedEffects = { hp: 0, sanity: 0, energy: 0, hydration: 0 },
  choiceSeeds = [],
  eventConstraint = '',
  physicalConstraints = [],
  developmentFacts = [],
  requiresMemoryContrast = false,
}) {
  return {
    levelSlug,
    levelFacts,  // 保存levelFacts供图片生成使用

    // 行动与结果
    action,
    result,
    cost,
    newPressure,
    previousContext,

    // 程序权威的回合契约。模型只能表达，不能改写这些结算。
    oldHook,
    resolvedHook,
    newFact,
    authorizedConsequence,
    newQuestion,
    forbiddenTerms,
    authorizedEffects,
    choiceSeeds,
    eventConstraint,
    physicalConstraints,
    developmentFacts,
    requiresMemoryContrast: requiresMemoryContrast === true,

    // 文学元素
    motif,

    // 视觉节拍（三镜头结构）
    visualBeats: buildVisualBeats({
      levelSlug,
      action,
      result,
      newPressure,
      levelFacts,
    }),

    // Scene functions are not paragraph slots or word quotas. A recalled
    // memory is optional expression, never a mandatory fifth paragraph.
    narrativeBeats: [
      { type: 'action_result', description: '让本轮行动的已结算结果进入现场' },
      { type: 'scene_detail', description: '不同现场细节先后改变人物判断' },
      { type: 'personal_stakes', description: '具体所见牵动此刻的欲望或顾虑' },
      { type: 'concrete_end', description: '停在具体画面，为玩家保留下一步' },
    ],
  };
}

/**
 * 构建三镜头视觉节拍
 * @param {Object} options
 * @returns {Array<VisualBeat>}
 */
function buildVisualBeats({ levelSlug, action, result, newPressure, levelFacts }) {
  const beats = [];

  // 第一张：空间镜头 - 建立玩家所处位置
  beats.push({
    type: 'space',
    shot: 'wide',
    subject: extractSpaceSubject(levelSlug, levelFacts),
    purpose: '建立玩家所处位置',
    description: '当前已知空间的全景，不添加场景类型',
  });

  // 第二张：证据镜头 - 展示本回合发现
  beats.push({
    type: 'evidence',
    shot: 'detail',
    subject: extractEvidenceSubject(action, result),
    purpose: '展示本回合发现',
    description: '只展示本轮已经出现的可见对象，不把观察写成异常变化',
  });

  // 第三张：后果镜头 - 无新压力时也不凭空制造威胁
  beats.push({
    type: 'pressure',
    shot: 'pressure',
    subject: extractPressureSubject(newPressure, levelFacts),
    purpose: '呈现当前状态',
    description: '同一地点的连续视角，未知悬念不当成可见实体',
  });

  return beats;
}

/**
 * 从层级事实中提取空间主体
 */
function extractSpaceSubject(levelSlug, levelFacts) {
  return levelFacts.spaceDescription || '当前所在空间全景';
}

/**
 * 从行动和结果中提取证据主体
 */
function extractEvidenceSubject(action, result) {
  return String(result || action || '当前已确认的可见特征');
}

/**
 * 从新压力中提取压力主体
 */
function extractPressureSubject(newPressure, levelFacts) {
  // newPressure is a question, not evidence of a visible change.
  return levelFacts.spaceDescription || '当前已确认的空间，不将疑问画成事实';
}

/**
 * 将 SceneCard 转换为文本生成提示词
 * @param {SceneCard} sceneCard
 * @param {Object} levelFacts
 * @returns {string}
 */
export function buildNarrativePrompt(sceneCard = {}, levelFacts = sceneCard.levelFacts ?? {}) {
  // Ordinary/legacy JSON and the formal prose path share ONE source packet
  // and prose policy; only their response envelope differs. Do not append a
  // second numbered paragraph plan that quietly restores fixed memory slots.
  return buildSingleScenePrompt({ ...sceneCard, levelFacts }, { responseMode: 'json' });
}

/**
 * 将 SceneCard 的 visualBeats 转换为图片提示词数组
 * @param {SceneCard} sceneCard
 * @param {Object} visualBible - 层级视觉圣经
 * @returns {Array<string>}
 */
export function buildImagePrompts(sceneCard, visualBible) {
  return sceneCard.visualBeats.map((beat) => buildShotPrompt(beat, visualBible));
}

/**
 * 构建单个镜头的图片提示词
 * @param {VisualBeat} beat
 * @param {Object} visualBible
 * @returns {string}
 */
function buildShotPrompt(beat, visualBible) {
  const base = `${visualBible.palette ? visualBible.palette.join('、') : ''}，${visualBible.materials ? visualBible.materials.join('、') : ''}`;
  const lighting = visualBible.lighting || '自然光线';
  const quality = visualBible.quality || '真实建筑摄影';

  switch (beat.type) {
    case 'space':
      return `${base}，广角远景，${beat.subject}，${lighting}，无人，无文字，无水印，16:9`;

    case 'evidence':
      return `${base}，特写镜头，${beat.subject}，${quality}，无人，无文字，16:9`;

    case 'pressure':
      return `${base}，中景镜头，${beat.subject}，${lighting}，无人，无文字，16:9`;

    default:
      return `${base}，${beat.subject}，${lighting}，无人，无文字，16:9`;
  }
}
