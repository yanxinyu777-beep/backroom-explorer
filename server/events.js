// 事件骰子系统：把"游戏感"从 LLM 自由发挥变成系统决定。
// 每回合：
//   1. 根据玩家动作更新累积状态（噪音、暴露、警觉度）
//   2. 掷骰子决定本回合的事件类型
//   3. 把事件作为硬约束塞给 LLM，LLM 只负责把结果写成文本

import crypto from 'node:crypto';

export const INITIAL_METERS = {
  noiseLevel: 0,
  exposure: 0,
  entityAwareness: 0,
  consecutiveQuiet: 0,
  consecutiveExposed: 0,
  unresolvedHooks: [],
};

function clamp(value, min = 0, max = 100) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function randomInt() {
  return crypto.randomInt(0, 1000) / 1000;
}

function rollChance(probability) {
  return randomInt() < Math.max(0, Math.min(1, probability));
}

function pick(list = [], fallback = '') {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (arr.length === 0) return fallback;
  return arr[Math.floor(randomInt() * arr.length)];
}

export function normalizeMeters(meters = {}) {
  return {
    noiseLevel: clamp(meters.noiseLevel ?? 0),
    exposure: clamp(meters.exposure ?? 0),
    entityAwareness: clamp(meters.entityAwareness ?? 0),
    consecutiveQuiet: Math.max(0, Number(meters.consecutiveQuiet ?? 0) | 0),
    consecutiveExposed: Math.max(0, Number(meters.consecutiveExposed ?? 0) | 0),
    unresolvedHooks: Array.isArray(meters.unresolvedHooks)
      ? meters.unresolvedHooks.filter((h) => h && typeof h === 'object').slice(-3)
      : [],
  };
}

// 根据动作类型 + 文本关键词，决定本回合状态如何变化。
function classifyActionImpact(actionText = '', actionType = '') {
  const text = String(actionText);
  const noisy = /(冲|跑|撞|砸|踢|踹|喊|叫|破坏|强行|大声|敲|拍打)/u.test(text);
  const sneaky = /(蹑|轻|缓|静|蹲|匍|藏|躲|隐蔽|屏息|放慢|压低)/u.test(text);
  const exposeLight = /(灯|手电|电筒|火光|照亮|打开光|亮起|火柴|蜡烛)/u.test(text);
  const cover = /(关灯|熄灯|关闭手电|关掉光|遮蔽|盖住|藏好)/u.test(text);
  const open = /(开阔|空旷|大厅|走廊中央|无遮蔽|沿主路)/u.test(text);
  const observe = /(观察|确认|查看|检查|侦察|聆听|嗅|留意|端详|分辨)/u.test(text);
  const rest = actionType === 'rest' || /(休息|等待|蹲守|缓口气|坐下)/u.test(text);

  return { noisy, sneaky, exposeLight, cover, open, observe, rest };
}

// 累积状态更新：上一动作的代价/收益落到 meters 上。
export function advanceMeters(prevMeters, actionText, actionType) {
  const meters = normalizeMeters(prevMeters);
  const impact = classifyActionImpact(actionText, actionType);

  let dNoise = -3; // 噪音每回合自然衰减
  if (impact.noisy) dNoise += 28;
  if (impact.sneaky) dNoise -= 6;
  if (impact.rest) dNoise -= 8;

  let dExposure = -2;
  if (impact.exposeLight) dExposure += 22;
  if (impact.cover) dExposure -= 18;
  if (impact.open) dExposure += 10;
  if (impact.sneaky) dExposure -= 4;

  meters.noiseLevel = clamp(meters.noiseLevel + dNoise);
  meters.exposure = clamp(meters.exposure + dExposure);

  // 警觉度由噪音 + 暴露驱动；蹲守/观察会缓慢降低
  let dAware = Math.floor(meters.noiseLevel * 0.18) + Math.floor(meters.exposure * 0.10) - 4;
  if (impact.rest || impact.sneaky) dAware -= 6;
  if (impact.observe) dAware -= 3;
  meters.entityAwareness = clamp(meters.entityAwareness + dAware);

  // 安静连击 / 暴露连击（用于触发"短暂安全窗"或"被锁定")
  if (meters.noiseLevel <= 15 && meters.exposure <= 20) {
    meters.consecutiveQuiet += 1;
    meters.consecutiveExposed = 0;
  } else if (meters.noiseLevel >= 50 || meters.exposure >= 60) {
    meters.consecutiveExposed += 1;
    meters.consecutiveQuiet = 0;
  } else {
    meters.consecutiveQuiet = Math.max(0, meters.consecutiveQuiet - 1);
    meters.consecutiveExposed = Math.max(0, meters.consecutiveExposed - 1);
  }

  return meters;
}

// 事件类型清单
export const EVENT_TYPES = {
  ENTITY_PATROL: { kind: 'threat', distance: '远', deathRisk: 0.05 },
  ENTITY_TRACK: { kind: 'threat', distance: '中', deathRisk: 0.18 },
  ENTITY_AMBUSH: { kind: 'threat', distance: '近', deathRisk: 0.45 },
  ENTITY_MIMIC: { kind: 'threat', distance: '中', deathRisk: 0.22 },
  ENTITY_LURE: { kind: 'threat', distance: '远', deathRisk: 0.15 },
  ENV_HAZARD: { kind: 'hazard', deathRisk: 0.12 },
  RESOURCE_DRAIN: { kind: 'hazard', deathRisk: 0.05 },
  FIND_SUPPLY: { kind: 'reward' },
  FIND_CLUE: { kind: 'reward' },
  FIND_PATH: { kind: 'reward' },
  SAFE_MOMENT: { kind: 'neutral' },
  STRANGE_SIGN: { kind: 'neutral' },
  HOOK_RESOLVE: { kind: 'callback' }, // 上一回合伏笔的兑现
};

// 掷出本回合事件
export function rollTurnEvents(meters, level, levelTurn, options = {}) {
  const m = normalizeMeters(meters);
  const turn = Number(levelTurn) || 0;
  const events = [];
  const random = typeof options.random === 'function' ? options.random : randomInt;
  const chance = (probability) => random() < Math.max(0, Math.min(1, probability));
  const choose = (list = [], fallback = '') => {
    const values = Array.isArray(list) ? list.filter(Boolean) : [];
    if (values.length === 0) return fallback;
    return values[Math.floor(random() * values.length)];
  };
  const availableEntities = Array.isArray(level?.entities) ? level.entities.filter(Boolean) : [];
  const availableFinds = Array.isArray(level?.finds) ? level.finds.filter(Boolean) : [];
  const availableHazards = Array.isArray(level?.hazards) ? level.hazards.filter(Boolean) : [];
  const operableObjects = Array.isArray(level?.sourceContract?.operableObjects)
    ? level.sourceContract.operableObjects.filter(Boolean)
    : [];
  const pathObjects = Array.isArray(level?.sourceContract?.pathObjects)
    ? level.sourceContract.pathObjects.filter(Boolean)
    : [];

  // 首次入层的程序动作只负责建立场景，不额外掷出线索、物资或实体事件。
  // 否则弱模型会同时处理“介绍空间 + 结算动作 + 发明新事件”，最容易
  // 把来源对象扩写成未经证实的脚步、标牌或威胁。
  if (turn <= 0 && (m.unresolvedHooks ?? []).length === 0) {
    return [];
  }

  // 优先消化未解伏笔（30% 概率兑现一个）
  const hookCandidates = (m.unresolvedHooks ?? []).filter((h) => Number(h.ttl ?? 0) > 0);
  if (hookCandidates.length > 0 && chance(0.45)) {
    events.push({ type: 'HOOK_RESOLVE', hook: hookCandidates[0] });
  }

  // 威胁分支：警觉度高 → 强威胁
  const threatRolled = (() => {
    if (availableEntities.length === 0) {
      return null;
    }
    const aw = m.entityAwareness;
    if (aw >= 80) {
      if (chance(0.55)) return chance(0.55) ? 'ENTITY_AMBUSH' : 'ENTITY_TRACK';
    }
    if (aw >= 55) {
      if (chance(0.50)) return chance(0.4) ? 'ENTITY_MIMIC' : 'ENTITY_TRACK';
    }
    if (aw >= 30) {
      if (chance(0.40)) return chance(0.5) ? 'ENTITY_PATROL' : 'ENTITY_LURE';
    }
    if (aw >= 12) {
      if (chance(0.28)) return 'ENTITY_PATROL';
    }
    return null;
  })();

  if (threatRolled) {
    const entityName = choose(availableEntities);
    events.push({
      type: threatRolled,
      entityName,
      sourceRef: `wiki:entity:${entityName}`,
    });
  }

  // 环境危害：高暴露/高噪音容易触发
  if (events.length < 2) {
    const envChance = (m.exposure * 0.003) + (m.noiseLevel * 0.002) + (m.consecutiveExposed * 0.05);
    if (availableHazards.length > 0 && chance(Math.min(0.35, envChance))) {
      const hazardName = choose(availableHazards);
      events.push({ type: 'ENV_HAZARD', hazardName, sourceRef: `wiki:hazard:${hazardName}` });
    }
  }

  // 资源衰减：长回合数 + 资源消耗
  if (events.length === 0 && turn >= 3 && chance(0.18)) {
    events.push({ type: 'RESOURCE_DRAIN' });
  }

  // 机会事件（与威胁互斥时倾斜概率）
  const hasThreat = events.some((e) => EVENT_TYPES[e.type]?.kind === 'threat');
  if (!hasThreat) {
    const supplyChance = m.consecutiveQuiet >= 2 ? 0.45 : 0.28;
    if (availableFinds.length > 0 && chance(supplyChance)) {
      const itemName = choose(availableFinds);
      events.push({ type: 'FIND_SUPPLY', itemName, sourceRef: `wiki:item:${itemName}` });
    } else if (operableObjects.length > 0 && chance(0.25)) {
      const objectName = choose(operableObjects);
      events.push({ type: 'FIND_CLUE', objectName, sourceRef: `wiki:object:${objectName}` });
    } else if (turn >= 2 && pathObjects.length > 0 && chance(0.18)) {
      const pathObject = choose(pathObjects);
      events.push({ type: 'FIND_PATH', objectName: pathObject, sourceRef: `wiki:path:${pathObject}` });
    }
  }

  // 短暂安全窗（连续安静后 2 回合，奖励一个喘息）
  if (m.consecutiveQuiet >= 3 && events.length === 0 && chance(0.6)) {
    events.push({ type: 'SAFE_MOMENT' });
  }

  return events;
}

// 把事件骰子结果翻译成 LLM 必须遵守的硬约束文本
export function eventsToConstraint(events, meters, level) {
  if (!Array.isArray(events) || events.length === 0) return '';

  const lines = ['## 本回合必发事件（硬约束，不可改变事件性质，但可自由决定描写细节）'];

  for (const event of events) {
    switch (event.type) {
      case 'ENTITY_PATROL':
        lines.push(
          `- 事件：实体远距离巡逻`,
          `  实体：${event.entityName}`,
          `  距离：远；行为模式：patrol`,
          `  必须描写：只能使用当前 Wiki 已确认的空间对象呈现远距离活动规律，但实体本身不直接现身`,
          `  禁止：让实体直接出现在玩家面前；让威胁在本回合解除`,
        );
        break;
      case 'ENTITY_TRACK':
        lines.push(
          `- 事件：实体中距离追踪`,
          `  实体：${event.entityName}`,
          `  距离：中；行为模式：track`,
          `  必须描写：实体已经响应玩家的某种暴露（声音/光/标记/气味），正在靠近；玩家本回合需要做出躲避或转移决策`,
          `  禁止：让实体此回合就追上；写成"突然消失"`,
        );
        break;
      case 'ENTITY_AMBUSH':
        lines.push(
          `- 事件：实体近距离伏击`,
          `  实体：${event.entityName}`,
          `  距离：近；行为模式：ambush`,
          `  必须描写：实体借当前层已确认的可操作对象形成伏击，并提供一处可观察差异；玩家必须立刻反应`,
          `  禁止：让玩家轻松脱离；不写出可识别的差异线索`,
        );
        break;
      case 'ENTITY_MIMIC':
        lines.push(
          `- 事件：实体模仿`,
          `  实体：${event.entityName}`,
          `  行为模式：mimic`,
          `  必须描写：实体模仿当前场景已经存在的声音或反馈，但带一处可复核的小错误；不得新增广播、留言或人声来源`,
          `  禁止：让模仿过于明显；让玩家秒识破`,
        );
        break;
      case 'ENTITY_LURE':
        lines.push(
          `- 事件：实体诱导`,
          `  实体：${event.entityName}`,
          `  行为模式：lure`,
          `  必须描写：实体利用当前层已存在的对象或路径反馈诱导玩家；不得新增地图、安全屋或奖励物`,
          `  禁止：让诱导显得善意；让奖励真的到手`,
        );
        break;
      case 'ENV_HAZARD':
        lines.push(
          `- 事件：环境危害恶化`,
          `  危害：${event.hazardName}`,
          `  必须描写：上述 Wiki 已确认危害出现可观察变化，并与玩家上一动作的暴露或噪音直接相关`,
          `  禁止：写成与玩家行为无关的"随机变化"`,
        );
        break;
      case 'RESOURCE_DRAIN':
        lines.push(
          `- 事件：资源消耗加剧`,
          `  必须描写：玩家本回合明显感到饥渴/疲惫/伤口加重/手电变暗等资源压力`,
          `  effects 中至少一项资源（hydration/energy/hp）扣除 ≥ 5`,
        );
        break;
      case 'FIND_SUPPLY':
        lines.push(
          `- 事件：发现物资`,
          `  物品：${event.itemName}`,
          `  必须描写：物品的具体位置（在某个具体物体的旁边/里面），状态（半满/受损/完好），获取代价（要弯腰/要靠近危险位/要发出声响）`,
          `  禁止：物品凭空出现；玩家自动获得没有代价`,
        );
        break;
      case 'FIND_CLUE':
        lines.push(
          `- 事件：发现线索`,
          `  对象：${event.objectName}`,
          `  必须描写：通过检查该对象本身的材质、位置、声音或变化得到一条可验证信息`,
          `  禁止：凭空新增任何 Wiki 未确认的物件或痕迹`,
          `  禁止：用百科腔写"该层级…"；让线索把谜底直接说穿`,
        );
        break;
      case 'FIND_PATH':
        lines.push(
          `- 事件：发现路径`,
          `  路径对象：${event.objectName}`,
          `  必须描写：玩家从该 Wiki 已确认路径对象的连接、方向或尺度变化中发现新的通行可能，并给出代价`,
          `  禁止：新增对象字段之外的路径结构`,
          `  禁止：写成"轻松发现的安全出口"`,
        );
        break;
      case 'SAFE_MOMENT':
        lines.push(
          `- 事件：短暂安全窗`,
          `  必须描写：本回合环境反馈暂时稳定，玩家有一两分钟整理、观察或小幅恢复，但稳定状态有明确时限`,
          `  禁止：写成绝对安全；让玩家以为危险解除`,
        );
        break;
      case 'HOOK_RESOLVE':
        lines.push(
          `- 事件：上一回合伏笔的兑现`,
          `  伏笔：${event.hook?.summary ?? '未明伏笔'}`,
          `  必须描写：把这条之前埋下的细节落实（之前听见的声音真的来了、之前看见的痕迹现在有了来源、之前的承诺被打破）`,
        );
        break;
      default:
        break;
    }
  }

  // 状态参考（让 LLM 知道当前压力曲线）
  lines.push('');
  lines.push(`## 当前压力计`);
  lines.push(`噪音=${meters.noiseLevel} / 暴露=${meters.exposure} / 实体警觉=${meters.entityAwareness}`);
  lines.push(`（这些是系统计量，不要在文本中直接出现数字，但要让叙事符合这个压力等级）`);

  return lines.join('\n');
}

// 从 LLM 输出中提取/构造一个伏笔，留到下一回合可能兑现
export function extractHookFromScene(scene, events) {
  // 优先用 LLM 自己留的钩子
  const llmHook = scene?.unresolvedHook || scene?.hook;
  if (llmHook && typeof llmHook === 'string' && llmHook.trim().length > 4) {
    return { summary: llmHook.trim().slice(0, 80), ttl: 2, fromTurn: Date.now() };
  }
  // 退而求其次：威胁/异象事件天然是伏笔
  const seedEvent = events.find((e) =>
    ['ENTITY_PATROL', 'ENTITY_LURE', 'FIND_CLUE'].includes(e.type),
  );
  if (seedEvent) {
    return {
      summary: `本回合事件 ${seedEvent.type} 的余响`,
      ttl: 2,
      fromTurn: Date.now(),
    };
  }
  return null;
}

// 衰减并合并伏笔
export function advanceHooks(prevHooks = [], newHook = null) {
  const aged = (Array.isArray(prevHooks) ? prevHooks : [])
    .map((h) => ({ ...h, ttl: Number(h?.ttl ?? 0) - 1 }))
    .filter((h) => h.ttl > 0);
  if (newHook) aged.push(newHook);
  return aged.slice(-3);
}

// 描述当前压力，用于 UI 或调试
export function describeTension(meters) {
  const m = normalizeMeters(meters);
  const tension = m.noiseLevel * 0.35 + m.exposure * 0.30 + m.entityAwareness * 0.50;
  if (tension >= 70) return 'critical';
  if (tension >= 45) return 'high';
  if (tension >= 22) return 'rising';
  return 'calm';
}
