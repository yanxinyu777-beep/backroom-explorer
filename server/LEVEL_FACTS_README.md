# LevelFacts 数据结构文档

## 概述

LevelFacts 是为后室游戏设计的结构化层级事实数据模型。该模型的核心特点是**完整的证据溯源**：每条事实都保留原文证据、来源URL、所属章节、内容哈希和抓取时间，确保数据可验证、可追溯。

## 设计理念

### 1. 证据驱动
每条事实必须有明确的证据支撑，包括：
- **原文证据**：完整的语句片段，保留上下文
- **来源URL**：精确到页面的完整链接
- **所属章节**：标明事实来自哪个档案章节（描述、危害、实体等）
- **内容哈希**：SHA-256哈希值，用于验证数据完整性
- **抓取时间**：ISO 8601格式的时间戳

### 2. 结构化分类
将层级信息分为9个核心类别：
- **空间描述**（space）：物理空间的基本特征
- **材质信息**（materials）：环境材质和触感
- **感官规则**（sensoryRules）：视觉、听觉、触觉、嗅觉、温度感知
- **异常现象**（anomalies）：空间异常和特殊效应
- **危险因素**（hazards）：威胁生存的风险
- **实体信息**（entities）：生物和敌对存在
- **资源信息**（resources）：可获取的补给和物资
- **出口信息**（exits）：层级间的切出方法
- **可游戏性**（playability）：游戏化适配评估

### 3. 游戏优先
设计时充分考虑游戏化需求：
- 所有数据字段都可直接用于游戏逻辑
- 危险分级、实体威胁等级、资源获取难度等游戏化参数
- 可游戏性评估提供明确的实现建议

## 文件结构

```
server/
├── level-facts.d.ts              # TypeScript 类型定义
├── level-facts-validator.js      # 验证函数和工具
├── level-facts-example.js        # Level 828 示例数据
├── test-level-facts.js           # 验证测试脚本
└── LEVEL_FACTS_README.md         # 本文档
```

## 核心类型

### FactEvidence（事实证据）
```typescript
interface FactEvidence {
  evidence: string;           // 原文证据片段
  sourceUrl: string;          // 来源页面URL
  section: string;            // 所属章节
  contentHash: string;        // SHA-256哈希
  extractedAt: string;        // ISO 8601时间戳
  confidence?: number;        // 可信度 0-100
  polarity?: 'positive' | 'negated' | 'uncertain';  // 极性
}
```

### LevelIdentity（层级身份）
```typescript
interface LevelIdentity {
  slug: string;               // 唯一标识（如 "level-1"）
  title: string;              // 标题（如 "Level 1"）
  alias: string;              // 别名（如 "宜居地带"）
  isCanonical: boolean;       // 是否官方正典
  category: 'normal' | 'enigmatic' | 'sub' | 'negative';
}
```

### SpaceFact（空间描述事实）
```typescript
interface SpaceFact {
  description: string;        // 空间描述
  tags: string[];             // 特征标签
  evidence: FactEvidence;     // 证据
}
```

### HazardFact（危险事实）
```typescript
interface HazardFact {
  name: string;               // 危险名称
  description: string;        // 危险描述
  severity: 'low' | 'medium' | 'high' | 'extreme';
  countermeasures: string[];  // 应对措施
  evidence: FactEvidence;     // 证据
}
```

### EntityFact（实体事实）
```typescript
interface EntityFact {
  name: string;               // 实体名称
  description: string;        // 实体描述
  frequency: 'rare' | 'uncommon' | 'common' | 'abundant' | 'unknown';
  threatLevel: number;        // 威胁等级 0-5
  behaviors: string[];        // 行为特征
  evidence: FactEvidence;     // 证据
}
```

完整类型定义请参考 `level-facts.d.ts`。

## 使用方法

### 1. 创建证据对象

```javascript
import { createEvidence } from './level-facts-validator.js';

const evidence = createEvidence(
  'Level 1是一个巨大的仓库空间，由混凝土地面和荧光灯照明。',
  'https://backrooms-wiki-cn.wikidot.com/level-1',
  '描述'
);

// 生成的证据对象：
// {
//   evidence: 'Level 1是一个巨大的仓库空间...',
//   sourceUrl: 'https://backrooms-wiki-cn.wikidot.com/level-1',
//   section: '描述',
//   contentHash: 'a1b2c3d4e5f6...',  // SHA-256
//   extractedAt: '2026-07-20T10:30:00.000Z'
// }
```

### 2. 创建完整的 LevelFacts

```javascript
import { createLevelFacts } from './level-facts-validator.js';

const levelFacts = createLevelFacts({
  identity: {
    slug: 'level-1',
    title: 'Level 1',
    alias: '宜居地带',
    isCanonical: true,
    category: 'normal',
  },
  space: [
    {
      description: '无限延伸的仓库空间',
      tags: ['仓库', '开放空间'],
      evidence: createEvidence('...', 'url', 'section'),
    },
  ],
  hazards: [
    {
      name: '补给争夺',
      description: '其他流浪者可能争夺资源',
      severity: 'medium',
      countermeasures: ['避免冲突', '结伴行动'],
      evidence: createEvidence('...', 'url', 'section'),
    },
  ],
  // ... 其他字段
  playability: {
    playable: true,
    reason: '结构清晰，适合游戏化',
    suggestions: ['实现仓库探索', '资源收集系统'],
  },
});

// 自动生成 version, lastUpdated, integrityHash
```

### 3. 验证数据

```javascript
import { validateLevelFacts } from './level-facts-validator.js';

const result = validateLevelFacts(levelFacts);

if (result.valid) {
  console.log('验证通过！');
} else {
  console.log('错误：', result.errors);
  console.log('警告：', result.warnings);
}
```

### 4. 运行测试

```bash
cd server
node test-level-facts.js
```

## 示例数据：Level 828 "枕头堡"

完整示例见 `level-facts-example.js`，包含：

- **3条空间描述**：巨大堡垒、多层结构、空间规模
- **2条材质信息**：各式枕头、柔软织物
- **4条感官规则**：触觉柔软、声音吸收、光线柔和、温度恒定
- **2条异常现象**：结构变化、困倦感增强
- **3条危险因素**：窒息风险、方向迷失、长期消耗
- **1条实体信息**：枕头守卫
- **2条资源信息**：枕头、隐藏物资
- **3条出口信息**：到Level 11、Level 1、Level 6
- **可游戏性评估**：适合，提供7条实现建议

运行测试查看完整输出：
```bash
node test-level-facts.js
```

## 数据完整性保证

### 证据哈希
每条证据的 `contentHash` 是其 `evidence` 字段的 SHA-256 哈希值：
```javascript
contentHash = SHA256(evidence.evidence)
```

验证器会自动检查哈希一致性，如果不匹配会发出警告。

### 完整性哈希
整个 LevelFacts 对象的 `integrityHash` 是所有核心数据的 SHA-256 哈希值：
```javascript
integrityHash = SHA256(JSON.stringify({
  identity, space, materials, sensoryRules,
  anomalies, hazards, entities, resources,
  exits, playability
}))
```

可用于检测数据篡改或传输错误。

## 验证规则

### 必需字段验证
- 所有 evidence 对象必须包含 6 个核心字段
- 所有事实类型必须包含 name/description 等基础字段
- identity 和 playability 必须完整

### 格式验证
- URL 必须是有效的 HTTP/HTTPS 链接
- 时间戳必须是 ISO 8601 格式
- contentHash 必须是 64 位十六进制（SHA-256）
- integrityHash 必须是 64 位十六进制（SHA-256）

### 枚举值验证
- severity: low, medium, high, extreme
- frequency: rare, uncommon, common, abundant, unknown
- reliability: reliable, unreliable, random, conditional
- sense: visual, auditory, tactile, olfactory, thermal
- category: normal, enigmatic, sub, negative

### 数值范围验证
- confidence: 0-100
- threatLevel: 0-5

## 与现有系统集成

### 与 backrooms.js 的关系
- **backrooms.js**：负责从 Wiki 抓取原始数据，提供实时动态层级信息
- **LevelFacts**：负责结构化存储已验证的事实，提供稳定的游戏数据源

两者互补：
- 使用 backrooms.js 的 `getLevelData()` 抓取原始档案
- 从原始数据中提取事实并创建 LevelFacts
- LevelFacts 可作为缓存，减少重复抓取
- 游戏逻辑优先使用 LevelFacts，降级时使用动态数据

### 与 source-contract.js 的关系
- **source-contract.js**：使用规则匹配快速提取关键信息（危险、实体、物品等）
- **LevelFacts**：提供更细粒度的结构化存储，保留完整证据

可以结合使用：
1. 先用 source-contract 快速提取
2. 人工审核后转换为 LevelFacts 格式
3. 添加证据溯源和游戏化参数

### 集成示例

```javascript
import { getLevelData } from './backrooms.js';
import { buildSourceContract } from './source-contract.js';
import { createEvidence, createLevelFacts } from './level-facts-validator.js';

// 1. 抓取原始数据
const rawLevel = await getLevelData('level-1');

// 2. 使用 source-contract 提取基础信息
const contract = buildSourceContract(rawLevel);

// 3. 转换为 LevelFacts（人工审核后）
const levelFacts = createLevelFacts({
  identity: {
    slug: rawLevel.slug,
    title: rawLevel.label,
    alias: rawLevel.alias,
    isCanonical: true,
    category: 'normal',
  },
  hazards: contract.hazards.map(hazardName => ({
    name: hazardName,
    description: '...', // 从 contract.evidence 中提取
    severity: 'medium', // 人工评估
    countermeasures: ['...'],
    evidence: createEvidence(
      contract.evidence.find(e => e.canonical === hazardName)?.excerpt,
      rawLevel.url,
      '危害'
    ),
  })),
  // ... 其他字段
});
```

## 最佳实践

### 1. 证据质量
- 证据应包含完整的语句，不要截断关键信息
- 尽量选择官方档案的原文，避免二次解读
- 如果同一事实有多个证据来源，选择最权威的

### 2. 分类标准
- **空间描述**：纯物理特征，不涉及危险和实体
- **材质信息**：可触摸的表面材质
- **感官规则**：影响感知的普遍规律
- **异常现象**：超自然或非常规的空间特性
- **危险因素**：直接威胁生存的风险
- **实体信息**：有生命或类生命的存在
- **资源信息**：可获取的有益物品
- **出口信息**：层级间的转移方法

### 3. 游戏化参数
- **severity/threatLevel**：根据游戏平衡调整，不必严格对应档案
- **frequency/availability**：考虑玩家体验，避免过于稀有或过于泛滥
- **countermeasures/behaviors**：提供可操作的游戏机制提示

### 4. 可游戏性评估
评估时考虑：
- 是否有明确的空间结构（可导航）
- 是否有适度的危险性（不会瞬间致死）
- 是否有资源和目标（可探索）
- 是否有出口（可完成）

不适合游戏化的情况：
- 瞬间致死的层级
- 完全随机无结构的层级
- 纯叙事向没有空间的层级

## 扩展方向

### 1. 多语言支持
为 evidence 添加 language 字段：
```typescript
interface FactEvidence {
  // ...
  language?: string;  // 'zh-CN', 'en-US'
}
```

### 2. 版本控制
为每条事实添加版本历史：
```typescript
interface VersionedFact {
  current: FactEvidence;
  history: FactEvidence[];
}
```

### 3. 关系图谱
建立事实之间的关联：
```typescript
interface FactRelation {
  from: string;  // 事实ID
  to: string;    // 事实ID
  type: 'causes' | 'contradicts' | 'supports';
}
```

### 4. 可信度评分
实现自动可信度评分系统：
- 基于来源权威性（官方 Wiki > 用户提交）
- 基于证据数量（多来源交叉验证）
- 基于时效性（最新档案 > 旧版档案）

## 故障排查

### 验证失败：contentHash 不匹配
**原因**：evidence 字段被修改但 contentHash 未更新

**解决**：重新生成 contentHash
```javascript
import crypto from 'node:crypto';
fact.evidence.contentHash = crypto
  .createHash('sha256')
  .update(fact.evidence.evidence)
  .digest('hex');
```

### 验证失败：integrityHash 不匹配
**原因**：数据被修改但 integrityHash 未更新

**解决**：使用 `createLevelFacts()` 重新生成
```javascript
const updated = createLevelFacts(levelFacts);
```

### 验证警告：timestamp 格式无效
**原因**：extractedAt 不是标准 ISO 8601 格式

**解决**：使用标准方法生成
```javascript
fact.evidence.extractedAt = new Date().toISOString();
```

## 贡献指南

如需扩展 LevelFacts 数据结构：

1. **修改类型定义**：在 `level-facts.d.ts` 添加新类型
2. **更新验证器**：在 `level-facts-validator.js` 添加验证函数
3. **更新示例**：在 `level-facts-example.js` 添加示例数据
4. **运行测试**：确保 `node test-level-facts.js` 通过
5. **更新文档**：在本文档中说明新增字段的用途

## 许可与引用

本数据结构设计基于后室中文 Wiki 的档案格式，所有层级内容版权归原作者所有。

引用示例：
```
LevelFacts 数据结构 v1.0.0
后室游戏项目 - 2026
```

---

**最后更新**: 2026-07-20  
**维护者**: 后室游戏开发团队  
**联系方式**: 项目 GitHub Issues
