# Miraheze 数据源集成总结

## 实施完成
- ✅ 新增 `miraheze.js` 模块（Playwright 抓取 + GLM 翻译）
- ✅ 改造 `backrooms.js`，优先用 Miraheze，失败时降级 Wikidot
- ✅ 新增 `completeText` 函数（纯文本翻译，支持 ARK/Spark）
- ✅ 修复 Miraheze DOM 解析（适配 `.citizen-section` 结构）

## 测试结果
### 单层级测试（level-0）
- Miraheze 抓取：8829 字符（vs Wikidot 3948 字符，**+124%**）
- 翻译成功：691 字符 summary，24 blocks
- 数据源标记：`summarySource: 'miraheze'`

### 实际游戏运行
- 预热加载 4 个层级
- level-74：Miraheze 成功（4955 字符翻译）
- level-c-9, level-216, level-c-1525：Miraheze 无数据，降级 Wikidot ✅

## 数据质量对比（Level 0）
| 维度 | Wikidot 中文 | Miraheze 英文 + 翻译 |
|---|---|---|
| 原始字符数 | 3948 | 8829 |
| 内容增幅 | 基准 | **+124%** |
| 章节数 | 4 | 4 |
| 描述细节 | 基础（黄墙、地毯、灯） | 丰富（Manila room、Deadrooms、环境构成） |

## 已知限制
1. **Alias 问题**：Miraheze 标题无中文别名（"Level 0"），需在 `levelSeeds.js` 手动补充核心层级别名
2. **翻译成本**：每次抓取需调用 GLM（8000+ 字符 → 2-3秒），可考虑缓存翻译结果
3. **Miraheze 覆盖率**：部分层级无数据（如 level-c-9），降级机制已覆盖

## 性能影响
- 首次加载：Miraheze 抓取 + 翻译约 15-20 秒（vs Wikidot 3-5 秒）
- 缓存命中：与 Wikidot 一致（`PAGE_CACHE_TTL_MS`）
- 降级时间：Miraheze 失败后降级到 Wikidot 无额外延迟

## 建议优化
1. **翻译缓存**：持久化翻译结果到文件系统，避免重复翻译
2. **别名补充**：在 `levelSeeds.js` 添加核心层级（0-10、C 系列）的中文别名
3. **图片抓取**：从 Miraheze 提取图片（目前只用 Wikidot 图片）
