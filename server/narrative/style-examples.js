/**
 * 余烬幸存者风格库 - 原创结构范文
 *
 * 普通模型每次只接收一个短范例。范例保留结构占位符，不注入其他层级
 * 的道具或场景；它负责示范叙事温度、长短句节奏和“小型戏剧弧”。
 */

export const STYLE_EXAMPLES = {
  // 旧问题得到回答，再产生一条可利用的新事实
  hook_resolution: [
    '<主导感官>。\n\n我让<本回合行动>先发生。<现场对象>随即露出<具体证据>，它埋掉了一个错误判断，也把另一条路的价钱抬高。<直接代价>随后落下；后室一向吝啬，连答案也要从活人身上收税。等我重新抬头，<持续反馈>仍在逼我决定。',
  ],
  // 初次进入某层级
  first_entry: [
    '<落点反馈>。\n\n它不像<普通世界里的相似事物>，因为那里的一切终究会结束；眼前的<本层材质>却把同一种感觉一直送到看不见的地方。我从切入的恍惚里站稳，<开场动作>，而<来源事实>让原本寻常的空间露出一处不肯讲理的地方。过去的<授权记忆细节>只回来一瞬，<身体或资源代价>便把我拽回现场。英雄会把这叫作远征，我只想知道哪条路不会先吃掉我。',
  ],

  // 安静探索
  quiet_exploration: [
    '<行动结果>只发生一次。<第一现场事实>没有替我变出怪物或出口，<第二现场事实>却推翻了一个能害死人的日常判断。我试着用<普通经验>解释它，解释到一半便停了；这里不欠我合理。时间从<当前身体或资源>里割走一小块，眼前没有东西追来，但<路线或规律造成的压力>已经足够逼我选边。',
  ],

  // 发现异常
  discovery: [
    '不对。\n\n<观察对象>把<具体差异>摆到了我面前，普通经验在那一刻变成一件危险的旧衣服。我原先以为<旧判断>，现在只能承认<新判断>。<身体代价>先于解释落下；在现实世界，这点麻烦只配换来一句抱怨，在这里却可能值一条命。<路线后果>已经替下一步开好了价。',
  ],

  // 听见实体
  entity_heard: [
    '<声音反馈>隔着<空间阻隔>传来。起初我只把它当成噪声，验证之后，它才显出<已授权规律>；如果证据不能证明后面有东西，我便不替恐惧长出一张脸。\n\n随后声音停了。\n\n安静压住我的下一次呼吸时，<路线反馈>在另一方向发生变化。',
  ],

  // 资源消耗
  resource_drain: [
    '<已授权资源>只结算一次。它进入身体，或从库存里消失，留下<具体味道或触感>与<明确身体反馈>。我想起<程序提供的旧世界记忆>，那种过去嫌弃过的普通东西，如今听起来竟像一场宴席。缓解不是胜利，只是把失败推远了一小段；资源减少也让<下一段路线>变得更贵。',
  ],

  // 追逐
  chase: [
    '<撤离行动>立刻改变位置。\n\n我跑。\n\n<身体负担>、<噪声代价>和<已知威胁的反馈>依次落下，威胁没有长出事实之外的新能力。恐惧藏在一次失足、一次被我咽回去的喘息里。勇敢是活人写给活人的漂亮话；眼下我只有<可利用的路线规律>。',
  ],

  // 发现出口
  exit_found: [
    '<候选出口>并不显得慈悲，只与<已知参照>存在一处可观察差异。我声明接近，便只接近；我声明检查，便只检查。希望在后室里不是光，它更接近饥饿：催人向前，也会让人犯蠢。另一侧只露出<来源事实允许的反馈>，代价紧跟着落下。',
  ],

  // 切入新层级
  level_transition: [
    '<连续感官反馈>先断掉，世界才换了材质。\n\n我还活着。\n\n<新空间事实一>与<新空间事实二>先后进入视野，不需要档案替它们命名。上一层留下的<既有伤势或资源压力>没有因为换了地方便大发慈悲地消失。来路闭合了，或仍旧张着，必须明确。最后，<可行动的现场压力>动了一下。',
  ],
};

/**
 * 根据场景上下文选择合适的范文类别
 * @param {Object} sceneCard
 * @param {Object} context
 * @returns {string} 类别键名
 */
export function selectStyleCategory(sceneCard, context = {}) {
  const action = String(sceneCard?.action || '').toLowerCase();
  const pressure = String(sceneCard?.newPressure || '').toLowerCase();
  const isFirstEntry = !context.isContinuation;

  // 首次进入
  if (isFirstEntry) {
    return 'first_entry';
  }

  if (sceneCard?.oldHook) {
    return 'hook_resolution';
  }

  // 层级切换
  if (context.isTransition) {
    return 'level_transition';
  }

  // 追逐/危险
  if (/追|逃|跑|冲|躲/.test(action) || /追逐|逼近|贴近|加速/.test(pressure)) {
    return 'chase';
  }

  // 听见实体
  if (/声|响|敲|听/.test(action) || /声响|脚步|敲击|注视/.test(pressure)) {
    return 'entity_heard';
  }

  // 发现出口
  if (/出口|楼梯|门|通道/.test(action) && /离开|下|通向/.test(action)) {
    return 'exit_found';
  }

  // 资源消耗
  if (/喝|吃|休息|电池|手电/.test(action)) {
    return 'resource_drain';
  }

  // 发现异常
  if (/检查|查看|观察|发现/.test(action)) {
    return 'discovery';
  }

  // 默认：安静探索
  return 'quiet_exploration';
}

/**
 * 获取一个范文片段
 * @param {string} category
 * @param {string} seed - 用于在同类别中轮换选择
 * @returns {string}
 */
export function getStyleExample(category, seed = '') {
  const examples = STYLE_EXAMPLES[category] || STYLE_EXAMPLES.quiet_exploration;
  if (examples.length === 0) return '';

  // 用 seed 哈希在同类别中轮换
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const index = examples.length > 0 ? hash % examples.length : 0;
  return examples[index];
}

/**
 * 为提示词构建风格参照片段
 * @param {Object} sceneCard
 * @param {Object} context
 * @param {string} seed
 * @returns {string} 可直接嵌入提示词的文本
 */
export function buildStyleReference(sceneCard, context = {}, seed = '') {
  const category = selectStyleCategory(sceneCard, context);
  const example = getStyleExample(category, seed || sceneCard?.action || '');

  if (!example) return '';

  return `原创文风参照（尖括号是结构占位符；只学习物质感、戏剧推进和句子节奏的长短交替，不要复制措辞，也不要把占位符写进正文）：
"""
${example}
"""`;
}
