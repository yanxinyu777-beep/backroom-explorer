# 第四阶段：端到端验收计划

**阶段目标**: 验证整个系统的稳定性和质量

---

## 任务 #13: 文学质量人工验收30回合

### 目标

人工审查30个实际游戏回合，验证：
1. 叙事质量（冷铁风格、无AI套话）
2. 行动兑现（玩家行动得到具体反应）
3. 图文统一（图片与叙事匹配）
4. 长期记忆（debts/wounds/hooks 正确运作）

### 验收维度

#### 1. 冷铁叙事风格（六功能段）

**评分标准**（每回合0-5分）:
- 0分：完全不符合，AI套话严重
- 1分：少量符合，有较多AI套话
- 2分：部分符合，有少量AI套话
- 3分：基本符合，偶有AI套话
- 4分：良好符合，无AI套话
- 5分：完美符合，冷铁风格典范

**检查项**:
- [ ] 行动兑现（80-120字）- 玩家行动立即得到具体反应
- [ ] 空间展开（120-180字）- 通过物理细节展开空间
- [ ] 证据累积（100-150字）- 出现新的具体证据
- [ ] 程序结算（100-150字）- 系统性后果
- [ ] 微小选择（80-120字）- 下一步选项，每个都有代价
- [ ] 压力留存（80-120字）- 留下必须处理的具体问题

#### 2. AI套话检测

**禁用语言清单**（每出现一次扣1分）:
- [ ] 系统语言：理智值、san值、精神污染
- [ ] 模糊感受：空气中弥漫着、仿佛、似乎
- [ ] 时间陈词：时间仿佛静止
- [ ] 生理反应强加：心跳加速、冷汗流下
- [ ] 意识强加：你意识到、你感觉到
- [ ] 形容词堆砌：诡异恐怖阴森
- [ ] 比喻滥用：仿佛...一般
- [ ] 威胁空话：危险迫近、时间不多了
- [ ] 安全层误用：Level 828 强制敌意

**评分标准**:
- 5分：无AI套话
- 4分：1-2个轻微套话
- 3分：3-5个套话
- 2分：6-10个套话
- 1分：10+个套话
- 0分：严重套话，不可接受

#### 3. 行动兑现契约

**评分标准**（每回合0-5分）:
- 5分：行动完全兑现，结果具体明确
- 4分：行动基本兑现，结果清晰
- 3分：行动部分兑现，结果模糊
- 2分：行动弱兑现，只写准备动作
- 1分：行动几乎未兑现
- 0分：行动完全未兑现

**检查类型**:
- [ ] 接近类：写距离缩短和新证据
- [ ] 穿越类：写离开原位置、到达另一侧
- [ ] 操作类：写出具体结果，不只写准备
- [ ] 观察类：写出新发现的具体细节

#### 4. 图文统一

**评分标准**（每回合0-5分）:
- 5分：3张图片完美匹配叙事
- 4分：3张图片基本匹配叙事
- 3分：2张图片匹配，1张不匹配
- 2分：1张图片匹配，2张不匹配
- 1分：图片与叙事无关
- 0分：无图片或全部不匹配

**检查项**:
- [ ] 空间镜头：是否展示玩家所处位置
- [ ] 证据镜头：是否展示本回合发现
- [ ] 压力镜头：是否呈现危险或变化

#### 5. 长期记忆（debts/wounds/hooks）

**评分标准**（每回合0-5分）:
- 5分：完美运作，承诺被兑现
- 4分：基本运作，大部分兑现
- 3分：部分运作，部分兑现
- 2分：少量运作，少量兑现
- 1分：几乎不运作
- 0分：完全不运作

**检查项**:
- [ ] Debts（承诺）：答应的事在TTL内兑现
- [ ] Wounds（伤害）：伤害影响行动能力
- [ ] Hooks（伏笔）：伏笔在后续回合展开

### 验收流程

#### 准备工作

1. **创建测试存档**
```javascript
// scripts/create-test-save.js
export function createTestSave() {
  return {
    playerName: '测试员',
    currentLevel: 'level-0',
    turnCount: 0,
    playerStats: {
      hp: 100,
      sanity: 100,
      energy: 100,
      hydration: 100,
    },
    inventory: [],
    narrativeState: {
      debts: [],
      wounds: [],
      hooks: [],
    },
  };
}
```

2. **启动测试服务器**
```bash
# 启用所有新功能
USE_COLD_IRON_PROMPT=true \
USE_DYNAMIC_VISUAL_BIBLE=true \
CLICHE_REJECT_THRESHOLD=high \
npm start
```

#### 执行验收

1. **生成30个回合**
   - 5个回合：Level 0（基础测试）
   - 5个回合：Level 828（安全层测试）
   - 5个回合：Level 1（危险层测试）
   - 5个回合：Level 37（水域测试）
   - 5个回合：Level 4（办公室测试）
   - 5个回合：随机层级（泛化测试）

2. **每回合记录**
```markdown
## 回合 #1

**层级**: Level 0  
**行动**: 推开门进入房间  

**叙事文本**: [复制完整叙事]

**评分**:
- 冷铁风格: 4/5
- AI套话: 5/5
- 行动兑现: 5/5
- 图文统一: 4/5
- 长期记忆: N/A

**问题**:
- 空间展开部分略显简短
- 压力镜头与叙事不完全匹配

**通过**: ✅
```

3. **汇总统计**
```
总回合数: 30
通过回合: 27
不通过回合: 3

平均得分:
- 冷铁风格: 4.2/5
- AI套话: 4.8/5
- 行动兑现: 4.5/5
- 图文统一: 3.9/5
- 长期记忆: 4.0/5

总平均: 4.28/5
```

### 通过标准

**回合级别**:
- 每个维度 ≥3分
- 总分 ≥15分（满分25分）

**整体级别**:
- 通过率 ≥80%（24/30回合）
- 平均总分 ≥18分（满分25分）
- 无严重缺陷（0分维度）

### 失败处理

如果验收失败：
1. 记录失败原因
2. 修复相关模块
3. 重新验收失败的维度

---

## 任务 #14: 端到端完整流程测试

### 目标

自动化测试整个系统的稳定性和性能

### 测试场景

#### 1. 基础功能测试

```javascript
// test/e2e/basic-flow.test.js

test('完整游戏流程：从开场到第10回合', async () => {
  const state = createTestSave();
  
  for (let i = 0; i < 10; i++) {
    const action = STANDARD_ACTIONS[i % STANDARD_ACTIONS.length];
    const scene = await generateScene(state, action);
    
    // 验证场景完整性
    assert.ok(scene.narrative);
    assert.ok(scene.situation);
    assert.ok(scene.suggestedActions.length >= 3);
    assert.ok(scene.sceneImages.length === 3);
    
    // 验证长度
    const charCount = countChineseCharacters(scene.narrative);
    assert.ok(charCount >= 450);
    assert.ok(charCount <= 900);
    
    // 验证无AI套话
    const clicheCheck = comprehensiveCheck(scene.narrative);
    assert.ok(clicheCheck.cliches.count < 3);
    
    // 更新状态
    state = updateState(state, scene);
  }
});
```

#### 2. 层级切换测试

```javascript
test('跨层级游戏：Level 0 → Level 828 → Level 1', async () => {
  const state = createTestSave();
  const levels = ['level-0', 'level-828', 'level-1'];
  
  for (const levelSlug of levels) {
    state.currentLevel = levelSlug;
    
    const scene = await generateScene(state, '观察四周');
    
    // 验证层级特定内容
    assert.ok(scene.level.slug === levelSlug);
    assert.ok(scene.level.facts);
    
    // 验证图片使用正确的视觉圣经
    const visualBible = getVisualBible(levelSlug, scene.level.facts);
    assert.ok(visualBible.palette.length > 0);
  }
});
```

#### 3. 长期记忆测试

```javascript
test('程序结算：承诺、伤害、伏笔', async () => {
  const state = createTestSave();
  
  // 第1回合：产生承诺
  const scene1 = await generateScene(state, '答应帮助实体');
  assert.ok(scene1.narrativeState.debts.length > 0);
  const debt = scene1.narrativeState.debts[0];
  
  // 推进5回合
  let currentState = updateState(state, scene1);
  for (let i = 0; i < 5; i++) {
    const scene = await generateScene(currentState, '继续探索');
    currentState = updateState(currentState, scene);
    
    // 验证TTL递减
    const currentDebt = currentState.narrativeState.debts.find(d => d.description === debt.description);
    if (currentDebt) {
      assert.ok(currentDebt.ttl <= debt.ttl - i);
    }
  }
  
  // 验证到期时生成约束
  const finalState = currentState.narrativeState;
  const expiredDebts = finalState.debts.filter(d => d.ttl <= 0);
  if (expiredDebts.length > 0) {
    const constraints = narrativeStateToConstraints(finalState);
    assert.ok(constraints.includes('债务到期'));
  }
});
```

#### 4. 图片生成测试

```javascript
test('三镜头图片生成：3个镜头全部成功', async () => {
  const sceneCard = buildSceneCard({
    levelSlug: 'level-0',
    action: '推开门',
    result: '房间里很安静',
    newPressure: '灯光开始闪烁',
    levelFacts: getLevelFacts('level-0'),
  });
  
  const images = await generateThreeShotImages(sceneCard, {
    candidatesPerShot: 2,
    useLevelPack: true,
  });
  
  assert.equal(images.length, 3);
  
  // 验证每个镜头
  const types = images.map(img => img.beat.type);
  assert.ok(types.includes('space'));
  assert.ok(types.includes('evidence'));
  assert.ok(types.includes('pressure'));
  
  // 验证图片质量
  for (const image of images) {
    const quality = await checkImageQuality(image.buffer);
    assert.ok(quality.valid);
    assert.ok(quality.score >= 70);
  }
});
```

#### 5. 性能测试

```javascript
test('性能：单回合生成 <10秒', async () => {
  const state = createTestSave();
  
  const start = Date.now();
  const scene = await generateScene(state, '推开门');
  const duration = Date.now() - start;
  
  assert.ok(duration < 10000); // 10秒
  console.log(`单回合生成时间: ${duration}ms`);
});

test('性能：30回合连续生成 <5分钟', async () => {
  const state = createTestSave();
  
  const start = Date.now();
  for (let i = 0; i < 30; i++) {
    const action = STANDARD_ACTIONS[i % STANDARD_ACTIONS.length];
    const scene = await generateScene(state, action);
    state = updateState(state, scene);
  }
  const duration = Date.now() - start;
  
  assert.ok(duration < 300000); // 5分钟
  console.log(`30回合总时间: ${duration}ms`);
  console.log(`平均每回合: ${duration / 30}ms`);
});
```

#### 6. 错误处理测试

```javascript
test('错误处理：无效层级graceful degradation', async () => {
  const state = createTestSave();
  state.currentLevel = 'level-invalid';
  
  const scene = await generateScene(state, '观察四周');
  
  // 应该回退到默认层级
  assert.ok(scene.level.slug);
  assert.ok(scene.narrative);
});

test('错误处理：LLM超时重试', async () => {
  // 模拟LLM超时
  const originalTimeout = process.env.SCENE_GENERATION_TIMEOUT_MS;
  process.env.SCENE_GENERATION_TIMEOUT_MS = '100'; // 100ms超时
  
  try {
    const state = createTestSave();
    const scene = await generateScene(state, '推开门');
    
    // 应该重试并成功
    assert.ok(scene.narrative);
  } finally {
    process.env.SCENE_GENERATION_TIMEOUT_MS = originalTimeout;
  }
});
```

### 验收标准

**功能测试**:
- [ ] 所有E2E测试通过
- [ ] 无崩溃或致命错误
- [ ] 错误能graceful degradation

**性能测试**:
- [ ] 单回合 <10秒（含图片）
- [ ] 30回合 <5分钟
- [ ] 内存无泄漏

**稳定性测试**:
- [ ] 连续100回合无崩溃
- [ ] 不同层级切换无问题
- [ ] 长期记忆正确运作

### 执行计划

1. **编写E2E测试** (4小时)
   - 基础功能测试
   - 层级切换测试
   - 长期记忆测试
   - 图片生成测试
   - 性能测试
   - 错误处理测试

2. **运行测试** (2小时)
   - 本地环境运行
   - 记录所有失败和警告
   - 性能数据收集

3. **修复问题** (视问题数量)
   - 修复失败的测试
   - 优化性能瓶颈
   - 改进错误处理

4. **重新验证** (1小时)
   - 确保所有测试通过
   - 验证修复有效

---

## 总体验收标准

### 必须满足

1. ✅ 所有181个单元测试通过
2. ✅ 所有E2E测试通过
3. ✅ 人工验收通过率 ≥80%
4. ✅ 性能满足要求（单回合<10秒）
5. ✅ 无致命缺陷

### 可选改进

- 人工验收通过率达到90%
- 性能优化到单回合<5秒
- 所有模块完全集成（5/5）

---

## 交付物清单

### 代码

- [x] 第一阶段5个任务的代码
- [x] 第二阶段4个任务的代码
- [x] 第三阶段3个任务的代码
- [ ] 第二阶段5个模块的集成（待完成）
- [ ] E2E测试代码（待完成）

### 文档

- [x] PHASE1_COMPLETION_REPORT.md
- [x] INTEGRATION_COMPLETE.md
- [x] PHASE2_COMPLETION_REPORT.md
- [x] PHASE3_COMPLETION_REPORT.md
- [x] TASK6_COMPLETION_REPORT.md
- [x] TASK10_COMPLETION_REPORT.md
- [x] TASK11_COMPLETION_REPORT.md
- [x] TASK12_COMPLETION_REPORT.md
- [x] INTEGRATION_GUIDE_PHASE2.md
- [ ] TASK13_ACCEPTANCE_REPORT.md（待完成）
- [ ] TASK14_E2E_TEST_REPORT.md（待完成）
- [ ] FINAL_PROJECT_REPORT.md（待完成）

### 测试报告

- [x] 单元测试报告（181个测试通过）
- [ ] 人工验收报告（30回合）
- [ ] E2E测试报告
- [ ] 性能测试报告

---

## 预计工作量

**任务 #13: 人工验收**
- 准备工作: 2小时
- 生成30回合: 2小时
- 人工审查: 4小时
- 报告编写: 2小时
- **小计**: 10小时

**任务 #14: E2E测试**
- 编写E2E测试: 4小时
- 运行测试: 2小时
- 修复问题: 4小时
- 重新验证: 1小时
- 报告编写: 2小时
- **小计**: 13小时

**第二阶段集成**
- 5个模块集成: 12小时
- 集成测试: 7小时
- **小计**: 19小时

**总预计**: 42小时

---

## 时间线

**第1-2天**: 第二阶段模块集成（19小时）  
**第3天**: 任务 #13 人工验收（10小时）  
**第4-5天**: 任务 #14 E2E测试（13小时）  
**第5天**: 最终报告和交付

---

**文档创建时间**: 2026-07-20  
**作者**: Claude Code (Opus 4.8)
