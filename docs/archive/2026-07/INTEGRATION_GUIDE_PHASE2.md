# 第二阶段模块集成指南

**目标**: 将第二阶段创建的5个模块集成到主流程中

---

## 模块列表

1. `server/flexible-quality.js` - 弹性质量判断
2. `server/cliche-detector.js` - AI套话检测
3. `server/domain/dynamic-visual-bible.js` - 动态视觉圣经
4. `server/cold-iron-prompt.js` - 冷铁叙事提示词
5. `server/narrative-state.js` - 程序结算系统

---

## 集成优先级

### 高优先级（立即改善）

#### 1. flexible-quality.js - 弹性质量判断

**目标**: 替换硬编码的500字最低标准

**修改位置**: `server/story.js` 第46-50行

**当前代码**:
```javascript
export const TEXT_QUALITY_STANDARD = {
  minimumScore: 75,
  minimumNarrativeLength: 500,  // ← 硬编码
  minimumSituationLength: 180,
};
```

**修改方案**:
```javascript
import { 
  inferSceneType, 
  validateNarrativeLength, 
  meetsMinimumLength 
} from './flexible-quality.js';

// 在质量检查函数中（第1590-1650行附近）
function checkSceneQuality(scene, context = {}) {
  const narrativeChineseCharacters = countChineseCharacters(scene.narrative);
  
  // 推断场景类型
  const sceneType = inferSceneType({
    turnNumber: context.turnNumber,
    actionText: context.actionText,
    levelSlug: context.levelSlug,
  });
  
  // 使用弹性长度判断
  const lengthCheck = validateNarrativeLength(
    scene.narrative, 
    sceneType, 
    context
  );
  
  let score = 100;
  
  // 根据严重程度扣分
  if (lengthCheck.severity === 'critical') {
    score -= 40; // 硬下限120字
  } else if (lengthCheck.severity === 'high') {
    score -= 20; // 低于场景类型最低标准
  } else if (lengthCheck.severity === 'medium') {
    score -= 10; // 超出上限
  } else if (lengthCheck.severity === 'low') {
    score -= 5;  // 接近目标但未达到
  }
  
  // ... 其他质量检查
}
```

**验证**: 确保不同场景类型有不同的合理长度要求

---

#### 2. cliche-detector.js - AI套话检测

**目标**: 在场景生成后自动检测并拒绝套话严重的内容

**修改位置**: `server/narrative/scene-generator.js` 第50-95行

**当前代码**:
```javascript
// 第二步：验证质量
const qualityResult = validateSimplifiedSceneQuality(scene, level, {
  turnNumber: context.turnNumber,
  hasHooks: context.hasHooks,
  actionFlags: context.actionFlags,
});
```

**修改方案**:
```javascript
import { comprehensiveCheck } from '../cliche-detector.js';

// 在质量验证后添加套话检测
async function generateSceneWithSceneCard({ level, actionText, context, ... }) {
  // ... 生成场景
  
  // 质量检查
  const qualityResult = validateSimplifiedSceneQuality(scene, level, context);
  
  // 套话检测
  const clicheCheck = comprehensiveCheck(
    scene.narrative, 
    level.slug, 
    context.phraseStats || {}
  );
  
  // 如果套话严重，拒绝并重试
  if (clicheCheck.cliches.severity === 'severe' || clicheCheck.cliches.severity === 'high') {
    console.warn(`[scene-gen] 检测到${clicheCheck.cliches.count}个AI套话，拒绝重试`);
    
    if (attempt < MAX_ATTEMPTS) {
      // 添加反馈到下次生成
      const feedback = `上次生成包含AI套话，请避免：${clicheCheck.report}`;
      // 重新生成...
      continue;
    }
  }
  
  // 更新高频短语统计（用于后续回合）
  context.phraseStats = clicheCheck.phraseStats;
  
  // ... 返回场景
}
```

**验证**: 生成一个回合，确保套话能被检测并拒绝

---

### 中优先级（改善体验）

#### 3. dynamic-visual-bible.js - 动态视觉圣经

**目标**: 在图片生成时使用动态视觉圣经而非硬编码

**修改位置**: `server/images/three-shot-system.js` 第22-75行

**当前代码**:
```javascript
import { getVisualBible } from '../domain/visual-bible.js';

export async function generateThreeShotImages(sceneCard, options = {}) {
  const visualBible = getVisualBible(sceneCard.levelSlug);
  // ...
}
```

**修改方案**:
```javascript
import { getVisualBible } from '../domain/dynamic-visual-bible.js';

export async function generateThreeShotImages(sceneCard, options = {}) {
  // 传入 levelFacts，使用动态生成
  const visualBible = getVisualBible(
    sceneCard.levelSlug, 
    sceneCard.levelFacts || null
  );
  
  // ... 其余逻辑不变
}
```

**注意**: 需要确保 `sceneCard` 包含 `levelFacts`

**修改位置2**: `server/domain/scene-card.js` 第24-71行

**添加 levelFacts**:
```javascript
export function buildSceneCard({
  levelSlug,
  action,
  result,
  cost = '',
  newPressure = '',
  previousContext = '',
  motif = '',
  levelFacts = null,  // ← 添加参数
}) {
  return {
    levelSlug,
    levelFacts,  // ← 保存到 SceneCard
    action,
    result,
    cost,
    newPressure,
    previousContext,
    motif,
    visualBeats: buildVisualBeats({ levelSlug, action, result, newPressure, levelFacts }),
    narrativePrompt: buildNarrativePrompt({ action, result, cost, newPressure, previousContext }),
    imagePrompts: buildImagePrompts({ levelSlug, action, result, newPressure, motif }),
  };
}
```

**验证**: 生成一个回合，检查图片是否使用了动态视觉圣经

---

#### 4. cold-iron-prompt.js - 冷铁叙事提示词

**目标**: 替换现有的 SCENE_SYSTEM_PROMPT

**修改位置**: `server/narrative/scene-generator.js` 第13行

**当前代码**:
```javascript
import { SCENE_SYSTEM_PROMPT } from '../scene-prompt.js';
```

**修改方案**:
```javascript
import { COLD_IRON_SYSTEM_PROMPT } from '../cold-iron-prompt.js';

// 在生成场景时使用
async function generateInitialScene(sceneCard, level, context, signal) {
  const response = await withTimeout(
    completeJson({
      system: COLD_IRON_SYSTEM_PROMPT,  // ← 使用冷铁提示词
      user: userPrompt,
      maxTokens: 2200,
      signal,
    }),
    GENERATION_TIMEOUT_MS,
    'initial_generation_timeout',
  );
  // ...
}
```

**或者渐进式迁移**:
```javascript
import { SCENE_SYSTEM_PROMPT } from '../scene-prompt.js';
import { COLD_IRON_SYSTEM_PROMPT } from '../cold-iron-prompt.js';

// 使用环境变量控制
const USE_COLD_IRON = process.env.USE_COLD_IRON_PROMPT !== 'false';
const SYSTEM_PROMPT = USE_COLD_IRON ? COLD_IRON_SYSTEM_PROMPT : SCENE_SYSTEM_PROMPT;
```

**验证**: 生成一个回合，检查叙事是否符合六功能段结构

---

#### 5. narrative-state.js - 程序结算系统

**目标**: 在场景生成后推进叙事状态（debts/wounds/hooks）

**修改位置**: `server/story.js` 第2900-3000行（generateScene 函数）

**当前代码**:
```javascript
async function generateScene(state, actionText, flags, seed, turnEvents, onProgress) {
  // ... 生成场景
  
  const scene = {
    narrative: generated.narrative,
    situation: generated.situation,
    suggestedActions: generated.suggestedActions,
    // ...
  };
  
  return scene;
}
```

**修改方案**:
```javascript
import { 
  advanceNarrativeState, 
  narrativeStateToConstraints 
} from './narrative-state.js';

async function generateScene(state, actionText, flags, seed, turnEvents, onProgress) {
  // ... 生成场景
  
  // 从场景中提取新的债务和伤害
  const newDebt = generated.newDebt || null;
  const newWound = generated.newWound || null;
  const newHook = extractHookFromScene(generated, turnEvents);
  
  // 推进叙事状态
  const narrativeState = advanceNarrativeState(
    state.narrativeState || { debts: [], wounds: [], hooks: [] },
    {
      newDebt,
      newWound,
      newHook,
    }
  );
  
  // 生成约束提示（用于下次生成）
  const constraints = narrativeStateToConstraints(narrativeState);
  
  const scene = {
    narrative: generated.narrative,
    situation: generated.situation,
    suggestedActions: generated.suggestedActions,
    narrativeState,  // ← 返回更新后的状态
    constraints,     // ← 用于下次生成的约束
    // ...
  };
  
  return scene;
}
```

**修改 Schema**: `server/state-schema.js`

添加 narrativeState 字段：
```javascript
export const stateSchema = {
  // ... 现有字段
  narrativeState: {
    debts: [], // [{ type, description, ttl, createdAt }]
    wounds: [], // [{ type, description, intensity, createdAt }]
    hooks: [], // [{ text, ttl, createdAt }]
  },
};
```

**验证**: 
1. 生成一个包含承诺的回合
2. 检查 narrativeState.debts 是否包含该承诺
3. 几回合后检查 TTL 是否递减
4. 到期时检查是否生成约束提示

---

## 集成步骤

### 第一步：准备环境变量

在 `.env` 中添加：
```bash
# 是否使用冷铁提示词（默认true）
USE_COLD_IRON_PROMPT=true

# 是否使用动态视觉圣经（默认true）
USE_DYNAMIC_VISUAL_BIBLE=true

# 套话检测阈值（high/severe会拒绝）
CLICHE_REJECT_THRESHOLD=high
```

### 第二步：按优先级逐个集成

建议顺序：
1. ✅ flexible-quality（立即改善长度判断）
2. ✅ cliche-detector（立即改善文本质量）
3. ✅ dynamic-visual-bible（改善图片质量）
4. ✅ cold-iron-prompt（改变叙事风格）
5. ✅ narrative-state（添加长期记忆）

### 第三步：每次集成后验证

**验证清单**:
- [ ] 运行完整测试套件（npm test）
- [ ] 生成3-5个实际游戏回合
- [ ] 检查日志无错误
- [ ] 检查性能无明显下降
- [ ] 人工审查叙事质量

### 第四步：回滚机制

每个模块都应该有回退开关：
```javascript
const USE_NEW_FEATURE = process.env.USE_NEW_FEATURE !== 'false';
if (USE_NEW_FEATURE) {
  // 新逻辑
} else {
  // 旧逻辑
}
```

---

## 预期影响

### flexible-quality
- ✅ 不再有500字硬门槛
- ✅ 场景类型感知（开场vs行动vs转场）
- ⚠️  可能需要调整质量评分逻辑

### cliche-detector
- ✅ 自动检测并拒绝AI套话
- ✅ 提高文本原创性
- ⚠️  可能增加重试次数（影响性能）

### dynamic-visual-bible
- ✅ 新层级自动生成视觉规范
- ✅ LevelFacts 驱动图片风格
- ⚠️  需要确保 SceneCard 包含 levelFacts

### cold-iron-prompt
- ✅ 叙事风格更统一（六功能段）
- ✅ 减少AI套话
- ⚠️  LLM 行为可能需要调整

### narrative-state
- ✅ 添加长期记忆（debts/wounds/hooks）
- ✅ 承诺必须兑现
- ⚠️  需要修改 state schema

---

## 风险与缓解

### 风险1：破坏现有功能

**缓解**:
- 每个模块都有环境变量开关
- 保留旧逻辑作为回退
- 逐个集成，每次验证

### 风险2：性能下降

**缓解**:
- 套话检测限制在 <10ms
- 动态视觉圣经缓存结果
- 监控每个回合的总时间

### 风险3：LLM 行为变化

**缓解**:
- 使用冷铁提示词前先小规模测试
- 保留旧提示词作为回退
- 收集用户反馈

---

## 测试计划

### 单元测试

所有模块已有单元测试：
- flexible-quality: 21个测试 ✅
- cliche-detector: 17个测试 ✅
- dynamic-visual-bible: 24个测试 ✅
- narrative-state: 19个测试 ✅

### 集成测试

需要添加的集成测试：
```javascript
// test/integration-phase2.test.js

test('弹性质量判断集成', async () => {
  const scene = await generateScene(state, '推开门', flags);
  assert.ok(scene.narrative.length >= 450);
});

test('套话检测集成', async () => {
  // 多次生成，确保无套话
  for (let i = 0; i < 5; i++) {
    const scene = await generateScene(state, '观察房间', flags);
    const check = comprehensiveCheck(scene.narrative);
    assert.ok(check.cliches.count < 3);
  }
});

test('动态视觉圣经集成', async () => {
  const images = await generateThreeShotImages(sceneCard);
  assert.equal(images.length, 3);
  // 检查是否使用了动态视觉圣经
});

test('程序结算集成', async () => {
  // 生成包含承诺的回合
  const scene1 = await generateScene(state, '答应帮忙', flags);
  assert.ok(scene1.narrativeState.debts.length > 0);
  
  // 几回合后检查TTL递减
  const scene5 = await generateScene(scene1.state, '继续前进', flags);
  assert.ok(scene5.narrativeState.debts[0].ttl < scene1.narrativeState.debts[0].ttl);
});
```

### 人工验收

生成30个回合，人工审查：
- [ ] 叙事长度合理（450-900字）
- [ ] 无AI套话
- [ ] 六功能段结构清晰
- [ ] 图片风格统一
- [ ] 承诺被兑现

---

## 预计工作量

**集成时间**:
- flexible-quality: 2小时
- cliche-detector: 3小时
- dynamic-visual-bible: 2小时
- cold-iron-prompt: 1小时
- narrative-state: 4小时
- **总计**: 12小时

**测试时间**:
- 集成测试编写: 3小时
- 人工验收: 4小时
- **总计**: 7小时

**总预计**: 19小时

---

## 成功标准

集成完成后应满足：

1. ✅ 所有181个测试通过
2. ✅ 新增的集成测试通过
3. ✅ 生成30个回合无崩溃
4. ✅ 人工审查质量提升
5. ✅ 性能无明显下降（<10%）

---

**文档创建时间**: 2026-07-20  
**作者**: Claude Code (Opus 4.8)
