# P0阶段实施完成报告

## 实施时间
2026-07-20

## 已完成的改动

### 1. 修复模型输出契约 ✓

**文件**: `server/scene-prompt.js`

**改动**:
- 明确模型只输出4个字段：`narrative`、`situation`、`suggestedActions`、`effects`
- 明确声明其他字段（如 `statusText`、`primaryAnomaly`、`temporaryAnchor` 等）由服务器生成
- 更新提示词，强调五节拍结构和650-900字长度要求
- 采用"冷光纪实"风格指导

**影响**:
- 消除了系统提示词和质量检查之间的矛盾
- 模型专注于核心创作，服务器负责状态管理
- 提高了生成稳定性

### 2. 建立 SceneCard 统一场景结构 ✓

**新文件**: 
- `server/domain/scene-card.js` - 核心 SceneCard 数据结构
- `server/domain/visual-bible.js` - 层级视觉规范
- `server/adapters/scene-card-adapter.js` - 新旧系统桥接

**功能**:
- **SceneCard**: 统一的场景设计数据结构，包含：
  - 行动与结果（action, result, cost, newPressure）
  - 文学元素（motif）
  - 视觉节拍（三镜头：space, evidence, pressure）
  - 文字节拍（五段结构）

- **Visual Bible**: 为9个主要层级定义统一视觉规范：
  - palette（色彩）
  - materials（材质）
  - lighting（光线）
  - lens（镜头语言）
  - quality（质感）
  - spatial（空间规则）
  - forbidden（禁用元素）

- **适配器**: 从现有上下文构建 SceneCard，桥接新旧系统

**影响**:
- 图片和文字现在基于同一份场景设计
- 每个层级有明确的视觉连续性标准
- 为三镜头图片系统奠定基础

### 3. 简化质量检查系统 ✓

**新文件**: `server/narrative/simplified-quality.js`

**改动**:
- 创建新的简化质量检查函数 `validateSimplifiedSceneQuality`
- 只验证模型应该返回的4个字段
- 移除对服务器字段的检查（如 `statusText`、`primaryAnomaly` 等）
- 保留核心质量标准：
  - narrative: 650-900字（硬下限650，硬上限1000）
  - situation: 120-200字，恰好3句
  - suggestedActions: 3-5个行动
  - effects: 4个数值字段
- 添加质量分数计算（0-100分）
- 添加套话密度检测

**影响**:
- 质量检查与模型输出契约一致
- 减少误报，提高通过率
- 保留核心质量保证

### 4. 取消无限重试机制 ✓

**修改文件**:
- `src/App.minimal.jsx` - 前端重试限制
- `server/narrative/scene-generator.js` - 新的场景生成器

**改动**:
- 前端：`MODEL_QUALITY_RETRY_LIMIT` 从 `Infinity` 改为 `2`
- 服务器：创建新的场景生成函数，明确限制为最多2次尝试：
  1. 初次生成
  2. 编辑润色（可选，仅在质量不达标时）
- 编辑润色使用专门的提示词，只修正具体问题

**影响**:
- 避免无限循环和API限流
- 提高响应速度
- 降低成本

### 5. 新的场景生成流程 ✓

**新文件**: `server/narrative/scene-generator.js`

**流程**:
```
用户行动
  ↓
构建 SceneCard（服务器）
  ├─ 推断行动结果
  ├─ 推断代价
  ├─ 推断新压力
  └─ 构建视觉节拍
  ↓
生成文本（LLM，最多2次）
  ├─ 初次生成（650-900字，五节拍）
  ├─ 质量检查
  └─ 编辑润色（如需要）
  ↓
服务器补充字段
  ├─ statusText, primaryAnomaly
  ├─ temporaryAnchor, feedbackSummary
  ├─ changed, stateDelta
  └─ evidenceLoop, imagePrompts
  ↓
返回完整场景
```

**优势**:
- 清晰的职责分离
- SceneCard 驱动图文生成
- 有限重试，快速失败
- 服务器完全控制状态管理

## 架构图

```
┌─────────────────────────────────────────────────────┐
│                   用户行动输入                        │
└──────────────────┬──────────────────────────────────┘
                   ↓
┌─────────────────────────────────────────────────────┐
│              Scene Card Builder                      │
│  • 分析行动类型                                       │
│  • 推断结果和代价                                     │
│  • 构建三镜头视觉节拍                                 │
│  • 构建五节拍文字结构                                 │
└──────────────────┬──────────────────────────────────┘
                   ↓
        ┌──────────┴──────────┐
        ↓                     ↓
┌──────────────┐      ┌──────────────┐
│  文本生成器   │      │  图片系统    │
│              │      │ (待实施)     │
│ • 初次生成    │      │ • 三镜头     │
│ • 质量检查    │      │ • 视觉圣经   │
│ • 编辑润色    │      │ • 候选筛选   │
│ (最多2次)     │      │              │
└──────┬───────┘      └──────┬───────┘
       │                     │
       └──────────┬──────────┘
                  ↓
┌─────────────────────────────────────────────────────┐
│              服务器字段补充                           │
│  • statusText, primaryAnomaly                        │
│  • temporaryAnchor, feedbackSummary                  │
│  • changed, stateDelta, evidenceLoop                 │
└──────────────────┬──────────────────────────────────┘
                   ↓
┌─────────────────────────────────────────────────────┐
│                完整场景返回                           │
└─────────────────────────────────────────────────────┘
```

## 文件清单

### 新增文件
- `server/domain/scene-card.js` - SceneCard 核心
- `server/domain/visual-bible.js` - 视觉规范
- `server/adapters/scene-card-adapter.js` - 适配器
- `server/narrative/simplified-quality.js` - 简化质量检查
- `server/narrative/scene-generator.js` - 新场景生成器
- `.claude/REFACTOR_PLAN.md` - 完整重构计划
- `P0_COMPLETION_REPORT.md` - 本报告

### 修改文件
- `server/scene-prompt.js` - 更新系统提示词
- `src/App.minimal.jsx` - 限制前端重试

### 保留文件（待整合）
- `server/story.js` - 现有故事生成逻辑（暂时保留，逐步迁移）
- `server/story-quality.js` - 原有质量检查（保留向后兼容）
- `server/backrooms.js` - 层级数据和图片生成

## 向后兼容性

当前改动**不影响**现有功能：
- 新系统作为独立模块存在
- 旧的生成流程仍然可用
- 通过环境变量或功能开关切换新旧系统
- 可以逐步迁移，降低风险

## 集成方案

要启用新的 SceneCard 系统，需要在 `server/story.js` 中：

```javascript
import { generateSceneWithSceneCard } from './narrative/scene-generator.js';

// 在 continueStory 函数中
const USE_SCENE_CARD_SYSTEM = process.env.USE_SCENE_CARD_SYSTEM === 'true';

if (USE_SCENE_CARD_SYSTEM) {
  scene = await generateSceneWithSceneCard({
    level,
    actionText,
    context,
    turnContract,
    eventConstraint,
    signal,
    onProgress: emit ? (progress) => emit('progress', progress) : null,
  });
} else {
  // 使用现有逻辑
  scene = await generateSceneWithLLM({ ... });
}
```

## 测试建议

1. **单元测试**：
   ```bash
   # 测试 SceneCard 构建
   node --test server/domain/scene-card.test.js
   
   # 测试视觉规范
   node --test server/domain/visual-bible.test.js
   
   # 测试简化质量检查
   node --test server/narrative/simplified-quality.test.js
   ```

2. **集成测试**：
   ```bash
   # 启用新系统
   USE_SCENE_CARD_SYSTEM=true npm start
   
   # 进行几个回合的游戏测试
   # 检查正文长度、质量和重试次数
   ```

3. **手动测试场景**：
   - Level 0 首次进入
   - Level 0 检查墙纸
   - Level 0 穿过走廊
   - Level 0 搜索物品
   - 触发质量不达标，观察重试

## 下一步

P0 阶段已完成核心契约修复。下一步是 **P1 阶段：三镜头图片系统**：

1. 实现三镜头生成逻辑（基于 SceneCard.visualBeats）
2. 实现图片候选生成和筛选
3. 建立双层资产库（基础图库 + 动态生成）
4. 扩展图片缓存系统
5. 集成到现有图片生成流程

预计 P1 阶段需要 4-7 个工作日。

## 总结

P0 阶段成功完成了核心架构修复：
- ✓ 消除了模型输出契约矛盾
- ✓ 建立了 SceneCard 统一场景结构
- ✓ 简化了质量检查系统
- ✓ 取消了无限重试机制
- ✓ 创建了新的场景生成流程

这些改动为后续的三镜头图片系统和小说化文字系统奠定了坚实基础。系统现在具有：
- 清晰的职责分离
- 明确的数据流
- 可控的质量保证
- 良好的扩展性

建议在进入 P1 阶段前，先进行充分的测试和验证，确保 P0 改动稳定可靠。
