/**
 * Level 828 "枕头堡" 示例数据
 *
 * 演示完整的 LevelFacts 数据结构
 */

import { createEvidence, createLevelFacts } from './level-facts-validator.js';

// 基础信息
const BASE_URL = 'https://backrooms-wiki-cn.wikidot.com/level-c-828';
const EXTRACTED_TIME = '2026-07-20T10:30:00.000Z';

// Level 828 枕头堡的完整事实数据
export const level828Facts = createLevelFacts({
  identity: {
    slug: 'level-c-828',
    title: 'Level C-828',
    alias: '枕头堡',
    isCanonical: true,
    category: 'enigmatic',
  },

  space: [
    {
      description: '该层级是一个由成千上万个枕头堆积而成的巨大堡垒状建筑，内部空间广阔且复杂。',
      tags: ['封闭空间', '人造结构', '迷宫式布局'],
      evidence: createEvidence(
        'Level C-828是一个由成千上万个枕头堆积而成的巨大堡垒状建筑。',
        BASE_URL,
        '描述'
      ),
    },
    {
      description: '堡垒内部由多层枕头走廊和房间组成，墙壁、地面、天花板均为各式枕头构成。',
      tags: ['多层结构', '房间系统', '走廊网络'],
      evidence: createEvidence(
        '堡垒内部由多层枕头走廊和房间组成，所有表面均由柔软的枕头覆盖。',
        BASE_URL,
        '描述'
      ),
    },
    {
      description: '空间规模约为300米×250米×40米，内部结构会缓慢变化，但不会完全重构。',
      tags: ['大型空间', '动态结构', '可预测变化'],
      evidence: createEvidence(
        '该层级空间规模估计为长300米、宽250米、高40米左右，内部结构存在缓慢变化。',
        BASE_URL,
        '描述'
      ),
    },
  ],

  materials: [
    {
      name: '各式枕头',
      description: '包含各种尺寸、颜色、材质的枕头，从标准睡枕到巨大靠垫，材质从棉质到丝绸不等。',
      location: ['墙壁', '地面', '天花板', '所有结构'],
      evidence: createEvidence(
        '构成层级的枕头种类繁多，包括各种尺寸和材质，从普通棉质枕头到华丽的丝绸靠垫。',
        BASE_URL,
        '描述'
      ),
    },
    {
      name: '柔软织物',
      description: '所有枕头表面均为柔软织物，触感舒适，能有效缓冲冲击力。',
      location: ['所有可接触表面'],
      evidence: createEvidence(
        '所有表面均由柔软的织物枕头覆盖，触摸时感到极度舒适。',
        BASE_URL,
        '描述'
      ),
    },
  ],

  sensoryRules: [
    {
      sense: 'tactile',
      rule: '所有表面触感柔软舒适，几乎无法造成物理伤害。',
      impact: ['跌落无伤害', '碰撞缓冲', '心理放松'],
      evidence: createEvidence(
        '由于所有表面都是枕头，流浪者在此层级几乎不可能因物理碰撞受伤。',
        BASE_URL,
        '描述'
      ),
    },
    {
      sense: 'auditory',
      rule: '声音被枕头吸收，回声微弱，远距离交流困难。',
      impact: ['声音传播受限', '方位判断困难', '安静环境'],
      evidence: createEvidence(
        '枕头材质会吸收大量声音，导致层级内异常安静，远距离呼喊难以传达。',
        BASE_URL,
        '生存难度'
      ),
    },
    {
      sense: 'visual',
      rule: '光线柔和均匀，来源不明，照度适中但无明显光源。',
      impact: ['阴影稀少', '深度判断困难', '时间感模糊'],
      evidence: createEvidence(
        '层级内部光线充足但来源不明，光线柔和均匀，不产生明显阴影。',
        BASE_URL,
        '描述'
      ),
    },
    {
      sense: 'thermal',
      rule: '温度恒定舒适，约为22-24摄氏度，湿度适中。',
      impact: ['不会失温', '不会过热', '体力消耗较低'],
      evidence: createEvidence(
        '层级内温度始终保持在舒适的22-24摄氏度之间，湿度适中。',
        BASE_URL,
        '生存难度'
      ),
    },
  ],

  anomalies: [
    {
      name: '结构缓慢变化',
      description: '枕头墙壁和通道会以极慢的速度移动和重组，但不会困住流浪者。',
      triggers: ['时间推移', '无明确触发条件'],
      effects: ['路径改变', '地图失效', '需重新探索'],
      evidence: createEvidence(
        '观察显示层级内的枕头结构会缓慢移动，但速度极慢，通常不会对流浪者造成直接威胁。',
        BASE_URL,
        '描述'
      ),
    },
    {
      name: '困倦感增强',
      description: '长时间停留会产生强烈困倦感，可能导致流浪者在枕头堆中睡着。',
      triggers: ['停留超过2小时', '坐卧在枕头上'],
      effects: ['警觉性下降', '睡眠时间延长', '可能陷入深度睡眠'],
      evidence: createEvidence(
        '在此层级停留较长时间的流浪者报告感到异常困倦，部分流浪者会不由自主地睡着。',
        BASE_URL,
        '生存难度'
      ),
    },
  ],

  hazards: [
    {
      name: '窒息风险',
      description: '在松软的枕头堆中陷入过深可能导致呼吸困难甚至窒息。',
      severity: 'medium',
      countermeasures: [
        '避免在松软区域长时间停留',
        '保持直立姿态',
        '结伴行动互相照应',
        '携带硬质物品防止下沉',
      ],
      evidence: createEvidence(
        '曾有流浪者报告在枕头堆较深处遇到呼吸困难，部分区域的枕头过于松软可能造成窒息危险。',
        BASE_URL,
        '危险'
      ),
    },
    {
      name: '方向迷失',
      description: '由于结构相似且缓慢变化，容易迷失方向，长期困在层级中。',
      severity: 'medium',
      countermeasures: [
        '使用标记物标记路径',
        '绘制地图',
        '定期返回已知位置',
        '避免深入探索',
      ],
      evidence: createEvidence(
        '许多流浪者报告在层级内迷路，由于所有区域看起来都很相似，且结构会变化，导航极其困难。',
        BASE_URL,
        '生存难度'
      ),
    },
    {
      name: '长期滞留消耗',
      description: '虽然环境舒适，但食物和水资源稀缺，长期滞留会导致饥饿和脱水。',
      severity: 'high',
      countermeasures: [
        '尽快寻找出口',
        '严格管理现有补给',
        '搜索枕头中可能藏匿的物资',
      ],
      evidence: createEvidence(
        '层级内几乎没有食物和水源，流浪者必须依靠随身携带的补给，长期滞留将面临饥饿和脱水风险。',
        BASE_URL,
        '生存难度'
      ),
    },
  ],

  entities: [
    {
      name: '枕头守卫',
      description: '由枕头构成的类人形实体，身高约2米，会在层级中巡逻，通常不主动攻击。',
      frequency: 'uncommon',
      threatLevel: 1,
      behaviors: [
        '沿固定路线缓慢巡逻',
        '对大声喧哗或破坏行为会表示警告',
        '如果流浪者持续违规会尝试驱逐',
        '移动速度慢，容易躲避',
      ],
      evidence: createEvidence(
        '部分流浪者报告遇到由枕头构成的类人形实体，称其为"枕头守卫"。这些实体通常在层级中巡逻，对破坏行为表示不满，但很少主动攻击。',
        BASE_URL,
        '实体'
      ),
    },
  ],

  resources: [
    {
      name: '枕头',
      description: '可以收集枕头作为便携式缓冲材料或临时休息用品。',
      availability: 'easy',
      locations: ['任何位置', '墙壁', '地面'],
      portable: true,
      evidence: createEvidence(
        '层级内的枕头可以被取下并携带，作为缓冲材料或临时休息用品。',
        BASE_URL,
        '描述'
      ),
    },
    {
      name: '隐藏物资',
      description: '偶尔可在枕头堆中发现前人遗留的水、食物或其他补给。',
      availability: 'hard',
      locations: ['枕头堆深处', '房间角落', '隐蔽空间'],
      portable: true,
      evidence: createEvidence(
        '少数幸运的流浪者在枕头堆中发现了前人遗留的杏仁水、能量棒等补给。',
        BASE_URL,
        '基地与前哨站'
      ),
    },
  ],

  exits: [
    {
      targetLevel: 'level-11',
      targetName: 'Level 11',
      method: '在层级的最高层找到一扇标有"EXIT"字样的红色枕头门，推开后可到达Level 11。',
      reliability: 'reliable',
      conditions: ['必须到达最高层', '找到红色枕头门', '门上有"EXIT"标识'],
      evidence: createEvidence(
        '确认的出口是位于层级最高层的一扇红色枕头门，门上用白色字体写着"EXIT"，推开后可进入Level 11。',
        BASE_URL,
        '出口'
      ),
    },
    {
      targetLevel: 'level-1',
      targetName: 'Level 1',
      method: '在枕头堆中陷入过深并失去意识后，有概率醒来时发现自己回到Level 1。',
      reliability: 'unreliable',
      conditions: ['在枕头堆中深陷', '失去意识', '随机触发'],
      evidence: createEvidence(
        '部分流浪者报告在枕头堆中昏睡后醒来时发现自己回到了Level 1，但此方法不可靠且存在风险。',
        BASE_URL,
        '出口'
      ),
    },
    {
      targetLevel: 'level-6',
      targetName: 'Level 6',
      method: '在某些房间的枕头墙壁上可以找到隐藏的黑色枕头门，穿过后到达Level 6。',
      reliability: 'conditional',
      conditions: ['找到特定房间', '发现隐藏的黑色枕头门', '需仔细搜索'],
      evidence: createEvidence(
        '有流浪者报告在某些房间发现了隐藏的黑色枕头门，穿过后到达Level 6，但这些门的位置不固定。',
        BASE_URL,
        '出口'
      ),
    },
  ],

  playability: {
    playable: true,
    reason: '枕头堡具有明确的空间结构、适度的危险性、有趣的探索机制和多样的出口选择，非常适合游戏化。',
    suggestions: [
      '实现枕头的柔软物理特性（跌落无伤害、移动减速）',
      '设计缓慢变化的地图系统，让玩家体验结构改变',
      '添加困倦机制：长时间停留会降低移动速度和反应能力',
      '实现枕头守卫的巡逻和警告机制',
      '在枕头堆中随机生成隐藏物资，鼓励探索',
      '设计窒息风险区域，需要快速通过或避开',
      '实现声音吸收效果，限制玩家的听觉范围',
    ],
  },
});

// 导出用于测试
export default level828Facts;
