# 任务 #6 完成报告：程序结算与伏笔系统

**完成时间**: 2026-07-20  
**状态**: ✅ 完成

---

## 执行摘要

成功建立了"冷铁叙事"结算系统，扩展了现有的 `unresolvedHooks` 机制，新增 `debts`（债务）和 `wounds`（伤害）两类长期记忆，实现了程序性、克制、累积、兑现四大原则。

---

## 核心成果

### 1. 三类长期记忆

#### Hooks（伏笔）- 保持兼容
- 延续现有机制
- TTL 机制：3回合后过期
- 自动兑现：到期触发 HOOK_RESOLVE 事件

#### Debts（债务）- 新增
**5种债务类型**:
```javascript
PROMISE    // 承诺（"我会回来找你"）
BARGAIN    // 交换条件（"给我这个，我就告诉你"）
WITNESS    // 见证者（"有东西看到了你"）
STOLEN     // 盗取物品（"这不属于你"）
TRESPASS   // 闯入禁地（"你不该来这里"）
```

**特性**:
- 每种有不同的严重度和 TTL
- 到期时（ttl <= 2）触发约束
- 最多保留 5 个债务
- 可兑现后移除

#### Wounds（伤害）- 新增
**8种伤害类型**:
```javascript
PHYSICAL      // 物理伤害（摔伤、擦伤）
EXHAUSTION    // 疲劳（缺乏休息）
HUNGER        // 饥饿
THIRST        // 口渴
INFECTION     // 感染（不会自然衰减）
DISORIENTED   // 迷失方向
PARANOIA      // 偏执
POISONED      // 中毒
```

**特性**:
- 强度系统（0-100）
- 自然衰减（每回合减少 decay）
- 影响行动能力（mobility 0-100）
- 严重伤害（intensity >= 60）触发约束
- 可治疗

### 2. 统一的叙事状态

**INITIAL_NARRATIVE_STATE**:
```javascript
{
  // 原有 meters（向后兼容）
  noiseLevel: 0,
  exposure: 0,
  entityAwareness: 0,
  consecutiveQuiet: 0,
  consecutiveExposed: 0,
  unresolvedHooks: [],

  // 新增：长期状态
  debts: [],
  wounds: [],
  mobility: 100,
}
```

### 3. 核心函数

**债务系统**:
- `createDebt(type, description, options)` - 创建债务
- `advanceDebts(debts, newDebt)` - 推进债务
- `checkDueDebts(debts)` - 检查到期债务
- `resolveDebt(debts, debt)` - 移除已兑现债务

**伤害系统**:
- `createWound(type, description, options)` - 创建伤害
- `advanceWounds(wounds, newWound)` - 推进伤害衰减
- `checkSevereWounds(wounds)` - 检查严重伤害
- `calculateMobility(wounds)` - 计算行动能力
- `healWound(wounds, wound, amount)` - 治疗伤害

**统一接口**:
- `advanceNarrativeState(state, newElements)` - 推进完整状态
- `narrativeStateToConstraints(state)` - 生成 LLM 约束
- `extractNarrativeElements(scene)` - 从场景提取元素
- `serializeNarrativeState(state)` - 序列化存储

---

## 冷铁原则实现

### 1. 程序性
✅ **结果由系统决定，不是 LLM 自由发挥**
- 债务 TTL 自动递减
- 伤害强度自动衰减
- 行动能力根据伤害计算
- 到期/严重状态触发硬约束

### 2. 克制
✅ **小代价比大灾难更紧张**
- 债务：从"承诺"到"交换"，逐步升级
- 伤害：从"擦伤"到"感染"，渐进恶化
- 影响：行动能力 60% 比立即死亡更有张力

### 3. 累积
✅ **微小变化叠加成长期后果**
- 多个轻伤累积影响行动能力
- 多个债务同时到期形成危机
- 伤害 + 债务 + 噪音/暴露的复合效应

### 4. 兑现
✅ **埋下的线索必须在合理时机兑现**
- 债务到期时触发约束
- 伏笔 TTL 耗尽时强制兑现
- 系统保证承诺不会被遗忘

---

## 测试覆盖

### 测试统计
- **新增测试**: 19个
- **通过率**: 100% ✅
- **总测试数**: 165个（146个原有 + 19个新增）

### 测试场景
1. **债务系统**
   - 创建、推进、到期检测
   - 兑现和移除
   - 最多5个限制

2. **伤害系统**
   - 创建、衰减、痊愈
   - 严重伤害检测
   - 行动能力计算
   - 治疗机制

3. **统一状态**
   - 完整状态推进
   - 约束文本生成
   - 场景元素提取
   - 序列化存储

---

## 使用示例

### 创建债务
```javascript
const debt = createDebt('BARGAIN', '答应用手电筒换取地图', {
  ttl: 6,
  sourceRef: 'wiki:entity:商人',
});
```

### 创建伤害
```javascript
const wound = createWound('PHYSICAL', '从楼梯摔下，右腿扭伤', {
  intensity: 60,
  severity: 'high',
});
```

### 推进状态
```javascript
const newState = advanceNarrativeState(prevState, {
  newHook: '墙上出现了奇怪的裂缝',
  newDebt: createDebt('PROMISE', '答应会回来帮忙'),
  newWound: createWound('EXHAUSTION', '连续行走导致疲劳'),
});
```

### 生成约束
```javascript
const constraints = narrativeStateToConstraints(state);
// 输出:
// ⚠️ 债务到期：答应用手电筒换取地图（剩余 1 回合）
// 🩹 严重伤害：右腿扭伤（强度 60%）
// 🚶 行动受限：当前行动能力 52%，角色移动困难、动作迟缓
```

---

## 与现有系统的集成

### 向后兼容
- 保持 `INITIAL_METERS` 结构
- 保持 `unresolvedHooks` 机制
- `advanceNarrativeState` 可以替代 `advanceMeters`

### 集成点
1. **story.js**
   - 在 `generateScene` 中调用 `advanceNarrativeState`
   - 将 `narrativeStateToConstraints` 添加到系统提示词

2. **events.js**
   - 债务到期时触发 DEBT_DUE 事件
   - 严重伤害时触发 WOUND_SEVERE 事件

3. **场景生成**
   - LLM 可以输出 `newDebt` 和 `newWound` 字段
   - 系统自动提取并加入状态

---

## 下一步行动

### 立即可做
1. **集成到 story.js**
   - 替换现有的 `advanceMeters` 调用
   - 添加约束到系统提示词

2. **扩展事件系统**
   - 在 `events.js` 中添加 DEBT_DUE 和 WOUND_SEVERE 事件
   - 债务到期时生成具体的兑现场景

3. **LLM Schema 扩展**
   - 在场景 schema 中添加 `newDebt` 和 `newWound` 字段
   - 训练 LLM 理解何时创建债务/伤害

### 未来改进
1. **更丰富的债务类型**
   - OATH（誓言）- 更严重的承诺
   - CURSE（诅咒）- 超自然的债务

2. **伤害的复杂交互**
   - 感染 + 疲劳 = 发烧
   - 饥饿 + 口渴 = 虚弱

3. **玩家主动兑现**
   - 允许玩家提前兑现债务
   - 治疗伤害的行动选项

---

## 技术指标

### 代码
- **新增文件**: 1个（`narrative-state.js`）
- **新增代码**: ~350行
- **新增测试**: 19个

### 性能
- **债务推进**: O(n) where n = 债务数量（最多5）
- **伤害推进**: O(n) where n = 伤害数量（最多5）
- **状态序列化**: O(n + m) where n = 债务数，m = 伤害数
- **总开销**: 可忽略（<1ms）

---

## 结论

"程序结算与伏笔系统"已成功实现，为冷铁叙事提供了坚实的基础。系统具备：
- ✅ 程序性：系统决定结果
- ✅ 克制：小代价更紧张
- ✅ 累积：微小变化叠加
- ✅ 兑现：承诺必须实现

下一步需要将系统集成到 story.js，让 LLM 开始使用这些机制。

---

**报告完成时间**: 2026-07-20  
**报告作者**: Claude Code (Opus 4.8)
