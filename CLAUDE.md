# Backroom 项目工作约定

## 三角色协作流程

这个项目用三个子代理串行协作改进游戏，**职责严格分离**：

```
backroom-inspector  →  backroom-planner  →  backroom-developer
（找问题）             （设方案）             （改代码+自验）
```

### 触发方式

用户说什么 → 调哪个 agent：

- "审一遍 / 检验 / 扫违反 / 看哪些不符合 / 现在做得怎么样" → **inspector**
- "出方案 / 怎么修 / 规划一下 / 设计修复" → **planner**（前置必须有 inspector 报告）
- "开干 / 实施 / 按方案改 / 修一下" → **developer**（前置必须有 planner 方案）

完整流程跑一遍："审一遍并修复" → 串行调用三者。

### 边界（关键）

- inspector **只读**，不出方案
- planner **不写代码**，不动文件
- developer **不擅自宣判完成**——每条改动必须有客观验证

跨边界即失职。如果 planner 想直接改代码，停下叫 developer。

## 真理源

设计原则的权威来源（审计/规划/验证都以此为准）：

1. `docs/master-improvement-roadmap.md` —— 10 条 roadmap 原则
2. `server/story-quality.js` —— 文本硬规则（字数/动作/推断不确定性/跨域）
3. `server/text-quality-check.js` —— 元信息泄漏 / 脏数据 / 无效动作判定
4. `server/roadmap-quality-check.js` —— 10 条原则的运行时验证逻辑

宗旨四条轴线：**叙事质量 / 可玩性 / 沉浸感 / 稳定性**
后室味内核：**氛围 > 视觉、未知 > 答案、克制 > 渲染**

## 验证命令

| 命令 | 作用 | 是否调 LLM |
|------|------|-----------|
| `npm run check` | 语法检查 | 否 |
| `npm test` | 单元测试 | 否 |
| `npm run quality:text` | 文本质量审计（12 回合采样） | **是**（要 .env 配 BIGMODEL_API_KEY 等） |
| `npm run quality:roadmap` | roadmap 10 条运行时验证 | **是** |

inspector **不许跑 quality:*** 避免无谓 API 消耗。developer 在 .env 已配的环境下才跑。

## 启动

- 开发：`npm run dev`（前端 5173 + 后端 3001 并行）
- 单独后端：`node --watch server/index.js`
- 单独前端：`vite`

## 技术栈

React 19 + Vite 8 / Node 22+ + Express 5 / 智谱 GLM (BIGMODEL_API_KEY) + 字节豆包 (ARK) + 讯飞星火 (SPARK) / cheerio 抓取

## 写代码的约束（给 developer）

- 不引入新依赖
- 不重构超出方案范围
- 改 prompt **叠加约束**而不是替换原有约束
- 守住既有架构
- 不私自 commit
