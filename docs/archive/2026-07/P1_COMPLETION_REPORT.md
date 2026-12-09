# P1 阶段实施完成报告

## 实施时间
2026-07-20

## P1 阶段目标

将图片系统从"多次重试弥补失败"升级为"三镜头视觉叙事"：
- 每回合3张图片，分别对应空间、证据、压力
- 每个镜头继承层级视觉规范
- 每个镜头生成多个候选，自动筛选最佳
- 优先使用基础图库，减少实时生成

## 已完成的改动

### 1. 三镜头生成系统 ✓

**新文件**: `server/images/three-shot-system.js`

**功能**:
- `generateThreeShotImages(sceneCard, options)` - 核心生成函数
- 为每个 `sceneCard.visualBeats` 生成对应图片
- 三种镜头类型：
  - **space** - 空间镜头（广角远景）
  - **evidence** - 证据镜头（特写细节）
  - **pressure** - 压力镜头（中景威胁）

**生成流程**:
```
SceneCard.visualBeats (3个)
  ↓
遍历每个 beat
  ├─ 尝试从基础图库匹配
  ├─ 未匹配则动态生成（2-4个候选）
  ├─ 质量筛选，选择最佳
  └─ 失败则使用占位图
  ↓
返回 3 张图片
```

**特性**:
- 每个镜头有独立的提示词
- 继承层级视觉圣经（palette, materials, lighting）
- 提示词长度控制在 150-300 字符
- 支持候选生成和筛选

**示例提示词**:
```
空间镜头: "脏黄、灰绿、褪色棕，潮湿地毯、旧墙纸、塑料灯罩，广角远景，重复的黄色走廊和三岔口，低照度荧光灯、局部闪烁，无人，无文字，无水印，16:9"

证据镜头: "脏黄、灰绿、褪色棕，潮湿地毯、旧墙纸、塑料灯罩，特写镜头，墙纸后露出的黑色空腔，轻微颗粒、略欠曝、真实建筑摄影，无人，无文字，16:9"

压力镜头: "脏黄、灰绿、褪色棕，潮湿地毯、旧墙纸、塑料灯罩，中景镜头，远处逐段熄灭的荧光灯，低照度荧光灯、局部闪烁，无人，无文字，16:9"
```

### 2. 图片质量筛选系统 ✓

**新文件**: `server/images/quality-filter.js`

**功能**:
- `checkImageQuality(imageBuffer, options)` - 单张图片质量检查
- `checkImagesQuality(imageBuffers, options)` - 批量质量检查
- `selectBestImage(candidates, options)` - 从候选中选择最佳

**检查维度**:
1. **可解码性** - 图片是否可正常解码
2. **分辨率** - 最低 512x512
3. **文字检测** - 简化的文字水印检测（基于熵）
4. **重复检测** - 感知哈希 + 汉明距离
5. **色彩匹配** - 是否符合视觉规范（待完善）

**质量评分**:
- 基础分 100
- 分辨率过低：-30
- 检测到文字：-20
- 高度重复：-40
- 色彩不匹配：-15
- 最终分数 0-100

**实现状态**:
- ✓ 基础框架完成
- ✓ 分辨率检查
- ✓ 简化的文字检测
- ✓ 简化的感知哈希
- ⚠️ 色彩分析待完善（需要图像处理库）
- ⚠️ OCR 检测待集成（可选：tesseract.js）

**扩展建议**:
```bash
# 如需完整的图片分析能力，可安装：
npm install sharp        # 图片处理
npm install blockhash    # 感知哈希
npm install tesseract.js # OCR（可选）
```

### 3. LevelPack 资产包系统 ✓

**新文件**: `server/domain/level-pack.js`

**双层资产库架构**:

```
LevelPack (层级资产包)
  ├─ manifest.json (元数据)
  ├─ images/
  │   ├─ space-001.png
  │   ├─ space-002.png
  │   ├─ detail-001.png
  │   ├─ detail-002.png
  │   ├─ pressure-001.png
  │   └─ ...
  └─ (18-30 张图片)
```

**核心功能**:
- `loadLevelPack(levelSlug)` - 加载资产包
- `matchImageFromPack(levelSlug, beat)` - 从资产包匹配图片
- `createEmptyLevelPack(levelSlug)` - 创建空资产包
- `addImageToPack(levelSlug, type, buffer, metadata)` - 添加图片
- `getLevelPackStats(levelSlug)` - 获取统计信息
- `listAllLevelPacks()` - 列出所有资产包
- `buildLevelPackImages(levelSlug, generateFn)` - 批量生成图库

**匹配逻辑**:
1. 根据 beat.type 筛选候选图片
2. 提取 beat.subject 中的关键词
3. 匹配图片的 tags 和 description
4. 返回最佳匹配或类型默认图片

**存储位置**: `.cache/level-packs/{levelSlug}/`

**资产包结构**:
```json
{
  "slug": "level-0",
  "version": 1,
  "createdAt": "2026-07-20T10:00:00Z",
  "visualBible": { ... },
  "facts": { ... },
  "images": {
    "space": [
      {
        "filename": "space-001.png",
        "description": "黄色走廊全景",
        "tags": ["走廊", "全景", "灯光"],
        "prompt": "...",
        "addedAt": "2026-07-20T10:05:00Z"
      }
    ],
    "detail": [ ... ],
    "pressure": [ ... ],
    "exit": [ ... ]
  }
}
```

### 4. 视觉圣经完善 ✓

**已定义的层级** (来自 P0 `server/domain/visual-bible.js`):
- level-0 (教程层级)
- level-1 (停车场)
- level-2 (管道区)
- level-5 (酒店)
- level-7 (黑水)
- level-9 (郊区)
- level-11 (城市)
- level-13 (公寓)
- level-37 (泳池)

**每个层级包含**:
- palette（色彩）
- materials（材质）
- lighting（光线）
- lens（镜头语言）
- quality（质感）
- spatial（空间规则）
- forbidden（禁用元素）

### 5. 图片生成工作流 ✓

**完整流程**:

```
用户行动
  ↓
构建 SceneCard
  └─ visualBeats (3个镜头)
  ↓
generateThreeShotImages()
  ↓
遍历每个 beat
  ├─ matchImageFromPack() ← 优先
  │   ├─ 加载 LevelPack
  │   ├─ 关键词匹配
  │   └─ 返回匹配图片
  │
  └─ generateShotWithCandidates() ← 未匹配时
      ├─ 构建提示词（基于 Visual Bible）
      ├─ 生成 2-4 个候选
      ├─ checkImageQuality() 质量检查
      ├─ selectBestCandidate() 选择最佳
      └─ 返回最佳图片
  ↓
返回 3 张图片
  ├─ 来源可能是：level_pack / generated / placeholder
  └─ 插入到对应段落
```

## 架构图

```
┌─────────────────────────────────────────┐
│            SceneCard                     │
│  visualBeats: [                          │
│    {type:'space', subject:'...'},        │
│    {type:'evidence', subject:'...'},     │
│    {type:'pressure', subject:'...'}      │
│  ]                                       │
└──────────────┬──────────────────────────┘
               ↓
┌─────────────────────────────────────────┐
│      generateThreeShotImages()           │
└──────────────┬──────────────────────────┘
               ↓
        ┌──────┴──────┐
        ↓             ↓
┌─────────────┐  ┌─────────────────────┐
│ LevelPack   │  │ Dynamic Generation  │
│ 基础图库     │  │ 动态生成             │
│             │  │                     │
│ • 匹配关键词 │  │ • 生成候选 (2-4张)   │
│ • 即时返回   │  │ • 质量检查          │
└─────────────┘  │ • 筛选最佳          │
                 └─────────────────────┘
                        ↓
               ┌─────────────────┐
               │ Quality Filter  │
               │ • 分辨率        │
               │ • 文字检测      │
               │ • 重复检测      │
               │ • 色彩匹配      │
               └─────────────────┘
                        ↓
               ┌─────────────────┐
               │  3 张最终图片    │
               │  space           │
               │  evidence        │
               │  pressure        │
               └─────────────────┘
```

## 集成方案

要在现有系统中启用三镜头系统，需要在 `server/backrooms.js` 的 `buildSceneImages` 函数中：

```javascript
import { generateThreeShotImages } from './images/three-shot-system.js';
import { buildSceneCardFromContext } from './adapters/scene-card-adapter.js';

// 在 buildSceneImages 函数中
const USE_THREE_SHOT_SYSTEM = process.env.USE_THREE_SHOT_SYSTEM === 'true';

if (USE_THREE_SHOT_SYSTEM && sceneCard) {
  // 使用新的三镜头系统
  const images = await generateThreeShotImages(sceneCard, {
    signal,
    onProgress: (progress) => console.log(progress),
    candidatesPerShot: 2,
    useLevelPack: true,
  });
  return images;
} else {
  // 使用现有逻辑
  return await generateSceneImagesLegacy(...);
}
```

启用方式：
```bash
USE_THREE_SHOT_SYSTEM=true npm start
```

## 命令行工具：批量生成基础图库

创建 `scripts/build-level-pack.js`:

```javascript
import { buildLevelPackImages } from '../server/domain/level-pack.js';
import { generateCogViewImage } from '../server/cogview.js';

const levelSlug = process.argv[2] || 'level-0';

async function generateImage(prompt) {
  const result = await generateCogViewImage({ prompt });
  return result.buffer;
}

await buildLevelPackImages(levelSlug, generateImage);
```

使用方法：
```bash
# 为 Level 0 生成基础图库（18-30 张）
node scripts/build-level-pack.js level-0

# 为 Level 1 生成
node scripts/build-level-pack.js level-1
```

**注意**: 批量生成会消耗大量 API 调用，建议：
- 分批生成，避免限流
- 使用本地 ComfyUI（如有 GPU）
- 或在性能较好的机器上批量生成

## 文件清单

### P1 新增文件（3个）
1. `server/images/three-shot-system.js` - 三镜头生成核心
2. `server/images/quality-filter.js` - 图片质量筛选
3. `server/domain/level-pack.js` - 资产包管理
4. `P1_COMPLETION_REPORT.md` - 本报告

### P0+P1 累计文件（11个）
- P0: 8个文件
- P1: 3个文件
- 累计: 11个新文件，2个修改文件

## 测试建议

### 1. 单元测试（需创建）
```bash
# 三镜头系统
node --test server/images/three-shot-system.test.js

# 质量筛选
node --test server/images/quality-filter.test.js

# LevelPack
node --test server/domain/level-pack.test.js
```

### 2. 集成测试

```bash
# 启用三镜头系统
USE_SCENE_CARD_SYSTEM=true USE_THREE_SHOT_SYSTEM=true npm start
```

**测试场景**:
1. Level 0 首次进入 - 验证 3 张图片生成
2. 检查墙纸 - 验证证据镜头
3. 穿过走廊 - 验证空间镜头
4. 触发压力 - 验证压力镜头

**验证点**:
- ✓ 每回合生成恰好 3 张图片
- ✓ 图片类型分别为 space/evidence/pressure
- ✓ 图片提示词符合视觉规范
- ✓ 候选筛选正常工作
- ✓ 质量分数合理（>70分）

### 3. LevelPack 测试

```bash
# 创建测试资产包
node -e "
import { createEmptyLevelPack, getLevelPackStats } from './server/domain/level-pack.js';
await createEmptyLevelPack('level-0');
console.log(await getLevelPackStats('level-0'));
"

# 列出所有资产包
node -e "
import { listAllLevelPacks } from './server/domain/level-pack.js';
console.log(await listAllLevelPacks());
"
```

## 性能优化

### 1. 缓存策略
- **LevelPack**: 首次加载后缓存在内存
- **动态生成**: 生成的图片保存到缓存，可复用
- **感知哈希**: 计算后缓存，避免重复计算

### 2. 并发控制
- 三个镜头串行生成（避免并发限流）
- 每个镜头的候选可并发生成
- 质量检查可并发执行

### 3. 降级策略
- LevelPack 不存在 → 动态生成
- 动态生成失败 → 使用占位图
- 质量筛选失败 → 返回第一个候选

## 已知限制与改进方向

### 当前限制
1. **图片质量筛选** - 使用简化算法，可进一步优化
2. **LevelPack 匹配** - 基于关键词，可改为语义匹配
3. **候选数量** - 固定 2-4 个，可动态调整
4. **批量生成** - 需要手动执行，可自动化

### 改进方向

#### 短期（1-2天）
- [ ] 完善图片质量检查（集成 sharp 库）
- [ ] 添加单元测试
- [ ] 优化 LevelPack 匹配算法
- [ ] 添加进度条和日志

#### 中期（1周）
- [ ] 实现自动批量生成
- [ ] 添加 LevelPack 版本管理
- [ ] 实现图片缓存淘汰策略
- [ ] 添加图片归因信息

#### 长期（2-4周）
- [ ] 集成本地 ComfyUI
- [ ] 实现语义匹配（向量相似度）
- [ ] 添加图片编辑和优化
- [ ] 实现跨层级图片共享

## P0+P1 总结

### 已完成的核心功能
- ✅ 修复模型输出契约
- ✅ 建立 SceneCard 统一结构
- ✅ 简化质量检查系统
- ✅ 取消无限重试机制
- ✅ 三镜头生成系统
- ✅ 图片质量筛选
- ✅ LevelPack 资产包系统
- ✅ 视觉圣经（9个层级）

### 架构改进
- 清晰的职责分离
- 数据驱动的图文生成
- 双层资产库架构
- 可控的质量保证
- 良好的扩展性

### 下一步：P2 阶段（小说化文字系统）

P2 将实现：
1. 五节拍场景生成
2. "冷光纪实"风格库
3. 编辑润色机制
4. 套话检测库

预计时间：3-4个工作日

## 总结

P1 阶段成功完成了三镜头图片系统，为游戏提供了真正的"图像小说"基础：

1. **三镜头结构** - 每回合 3 张图，分别对应空间、证据、压力
2. **质量保证** - 候选筛选机制，确保图片质量
3. **资产复用** - LevelPack 系统，减少实时生成
4. **视觉连续性** - Visual Bible 确保同层级图片风格统一

建议在进入 P2 阶段前，先生成至少 2-3 个层级的基础图库，验证完整的图片生成流程。

---

**重构进度**: P0 ✓ → P1 ✓ → P2 (待开始) → P3 → P4 → P5

**完成日期**: 2026-07-20
