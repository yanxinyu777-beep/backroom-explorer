# LevelFacts 数据结构快速参考

## 核心理念

**证据驱动 + 结构化分类 + 游戏优先**

每条事实保留：原文证据、来源URL、章节、内容hash、抓取时间

## 文件清单

```
✓ level-facts.d.ts              类型定义（9个核心类型）
✓ level-facts-validator.js      验证函数和工具
✓ level-facts-example.js        Level 828 完整示例
✓ test-level-facts.js           验证测试脚本
✓ LEVEL_FACTS_README.md         详细文档
✓ LEVEL_FACTS_QUICKREF.md       本文档
```

## 9 大数据类别

| 类别 | 英文 | 核心字段 | 游戏用途 |
|------|------|----------|----------|
| 空间描述 | space | description, tags | 场景描述、环境渲染 |
| 材质信息 | materials | name, location | 物理交互、触觉反馈 |
| 感官规则 | sensoryRules | sense, rule, impact | 感官系统、方向误导 |
| 异常现象 | anomalies | name, triggers, effects | 特殊机制、事件触发 |
| 危险因素 | hazards | name, severity, countermeasures | 生存挑战、玩家策略 |
| 实体信息 | entities | name, frequency, threatLevel | 敌人AI、遭遇设计 |
| 资源信息 | resources | name, availability, portable | 物品系统、探索奖励 |
| 出口信息 | exits | targetLevel, method, reliability | 关卡切换、进度推进 |
| 可游戏性 | playability | playable, reason, suggestions | 开发决策、设计指南 |

## 5 分钟上手

### 1. 创建证据

```javascript
import { createEvidence } from './level-facts-validator.js';

const evidence = createEvidence(
  '这里的墙壁由枕头构成，触感柔软。',  // 原文证据
  'https://backrooms-wiki-cn.wikidot.com/level-c-828',  // 来源
  '描述'  // 章节
);
```

### 2. 构建事实数据

```javascript
import { createLevelFacts } from './level-facts-validator.js';

const facts = createLevelFacts({
  identity: {
    slug: 'level-c-828',
    title: 'Level C-828',
    alias: '枕头堡',
    isCanonical: true,
    category: 'enigmatic',
  },
  space: [{
    description: '巨大的枕头堡垒',
    tags: ['封闭空间', '人造结构'],
    evidence: evidence,
  }],
  hazards: [{
    name: '窒息风险',
    description: '枕头堆过深可能窒息',
    severity: 'medium',
    countermeasures: ['避免深处停留', '保持直立'],
    evidence: createEvidence('...', 'url', 'section'),
  }],
  playability: {
    playable: true,
    reason: '结构清晰，危险适度',
    suggestions: ['实现柔软物理', '困倦机制'],
  },
});
```

### 3. 验证数据

```javascript
import { validateLevelFacts } from './level-facts-validator.js';

const result = validateLevelFacts(facts);
console.log(result.valid ? '✓ 通过' : '✗ 失败', result.errors);
```

### 4. 运行测试

```bash
cd /d/yanxinyu/aicoding/backroom/server
node test-level-facts.js
```

## 验证规则速查

### 必需字段
- evidence: 所有事实必须有证据对象
- evidence.evidence: 原文不能为空，最少10字符
- evidence.sourceUrl: 必须是有效URL
- evidence.section: 章节名称不能为空
- evidence.contentHash: 必须是64位SHA-256
- evidence.extractedAt: 必须是ISO 8601时间戳

### 枚举值
- **severity**: low | medium | high | extreme
- **frequency**: rare | uncommon | common | abundant | unknown
- **reliability**: reliable | unreliable | random | conditional
- **sense**: visual | auditory | tactile | olfactory | thermal
- **category**: normal | enigmatic | sub | negative

### 数值范围
- **confidence**: 0-100
- **threatLevel**: 0-5

## 常用工具函数

```javascript
// 创建证据（自动生成hash和时间戳）
createEvidence(text, url, section)

// 创建完整数据（自动生成完整性hash）
createLevelFacts(data)

// 验证数据
validateLevelFacts(levelFacts)
// → { valid: boolean, errors: string[], warnings: string[] }
```

## Level 828 示例概览

```
Level C-828 "枕头堡"
├─ 身份: enigmatic, 官方正典
├─ 空间: 3条（堡垒结构、多层布局、300×250×40米）
├─ 材质: 2条（各式枕头、柔软织物）
├─ 感官: 4条（触觉、听觉、视觉、温度）
├─ 异常: 2条（结构变化、困倦感）
├─ 危险: 3条（窒息、迷失、消耗）
├─ 实体: 1条（枕头守卫）
├─ 资源: 2条（枕头、隐藏物资）
├─ 出口: 3条（→L11可靠, →L1不可靠, →L6有条件）
└─ 可游戏性: ✓ 适合（7条实现建议）
```

查看完整示例：`level-facts-example.js`

## 与现有系统集成

```
backrooms.js          ─抓取原始数据→  source-contract.js  ─快速提取→
     ↓                                      ↓
 动态Wiki数据                          规则匹配结果
     ↓                                      ↓
     └──────────── 人工审核整合 ────────────┘
                        ↓
                  LevelFacts
                 （结构化存储）
                        ↓
                   游戏逻辑
```

## 游戏化参数指南

| 参数 | 推荐值域 | 平衡考虑 |
|------|---------|----------|
| hazard.severity | medium-high | 避免extreme（瞬死） |
| entity.threatLevel | 1-3 | 避免5（必死） |
| entity.frequency | uncommon-common | 避免abundant（过多） |
| resource.availability | moderate-hard | 避免easy（无挑战） |
| exit.reliability | conditional-reliable | 提供进度感 |

## 可游戏性评估标准

**适合游戏化** ✓
- 明确的空间结构（可导航）
- 适度的危险（可应对）
- 探索价值（有资源/秘密）
- 明确的出口（可完成）

**不适合游戏化** ✗
- 瞬间致死
- 完全随机无结构
- 纯叙事无空间
- 无法操作/无交互

## 故障速查

| 问题 | 原因 | 解决方案 |
|------|------|---------|
| contentHash不匹配 | evidence被改 | 重新`createEvidence()` |
| integrityHash不匹配 | 数据被改 | 重新`createLevelFacts()` |
| timestamp无效 | 非ISO格式 | 用`new Date().toISOString()` |
| URL无效 | 格式错误 | 检查协议和域名 |

## 扩展方向

- [ ] 多语言支持（language字段）
- [ ] 版本控制（fact历史记录）
- [ ] 关系图谱（事实之间的因果关系）
- [ ] 自动可信度评分（基于来源权威性）
- [ ] 与游戏引擎的直接导入工具

## 下一步

1. **查看完整文档**: `LEVEL_FACTS_README.md`
2. **研究示例数据**: `level-facts-example.js`
3. **运行验证测试**: `node test-level-facts.js`
4. **创建你的第一个层级**: 参考 Level 828 模板

---

**版本**: v1.0.0  
**更新**: 2026-07-20  
**状态**: ✓ 已完成，可投入使用
