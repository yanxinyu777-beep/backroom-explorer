# 来源角色、完整验证与局部落点整改交接

日期：2026-10-08。该工作位未调用正文、生图或审图服务，未读出秘密、未改原缓存或随机层级池、未合并不同canon。下述程序与离线检查不是文学质量或三图完成证明；主智能体的单独真实生成另有记录。

## 已完成的通用修复

1. 写作角色使用明确白名单。阶段、口述、旧案例、来源假说、幻觉例子、推广及未到达地区不能靠`developmentFacts/allowedFacts/senseCandidates`改名后变成环境。角色随确定性归一化/拆句传播，缺来源不猜成观察。
2. 冒号后的区域条件在去导语前拆出。`几何构造……：在某些区域……`的后件不再继承观察角色。行为例示/频率＋变化谓词为`behavior-knowledge`，不是本轮已发生；“会映出光线”“不会随时间改变”和恒定涟漪不按“会”字误杀。
3. 确定物理属性和不确定成因分单位保留；无法解释原因只限制因果，不抹掉观察到的属性。实际禁止、通行、破坏、操作或风险谓词才构成规则，不再由一个`无法/不能`词覆盖整个静景。
4. 完整验证保留**所有原始entries**，包括日志、版权和历史，文字不改；这些档案内容不等于当前事件。完整原文与当前规则、条件规则、阶段规则、异地、间接/未知、未绑定描述分别保留。
5. 宏观移动长target提取来源中明确地点，例“沿走廊确认另一侧空间”绑定走廊，不要求整句逐字出现；同名局部优先当前区。无移动授权、幻觉、未激活阶段、口述禁入、否定目标均不会据此切换。
6. Writer可选最完整的同谓词原句代表，避免一束里堆多次涟漪；不同属性维度、条件、材质/颜色、强弱、否定、数量、安全和不确定原条款保留。只选已有完整句，不合成替代事实，不改验证原档。
7. 初始地点不能来自“或许存在”或可能突然出现的区域。确定沙漠、雪原、盆地、沼泽、洞穴等来源地形可由程序合法实例化；选择不冒称原站规定所有人落在那里。

## 公共接口

| 接口 | 用途和边界 |
| --- | --- |
| `SOURCE_WRITING_ELIGIBLE_ROLES`、`isSourceWritingUnitEligible`、`selectSourceWritingUnits` | 观察＋规则/条件/行为/距离/视角知识的显式写作门；知识不得被标环境 |
| `mapSourceWritingUnits` | caller使用同链转换，保父role/sourceRef/conditions/originalText |
| `matchSourceWritingUnits(text, units, {transform})` | 完整确定性原子句/束覆盖，返回fullyCovered、roles、eligible、observationOnly；不靠相似词猜来源，保所有完整派生父来源 |
| `buildSourceValidationView(projection)` | 原始sourceEntries与currentRules/currentObservations/conditionalRules/phaseRules/otherPlace/epistemic/unboundDescriptions分桶；不自动激活条件/阶段 |
| `selectRepresentativeWritingFacts(facts, {sourceRoleForFact})` | 可选的writer原句代表选择；非观察来源及受保护条款不被同对象代表覆盖 |

`selectSceneSource({turnScope})`已经提供`validationView`；主智能体须用适用桶审规则，不把整个sourceEntries当当前场景。旧完整原句不在当前短字符串包中，是正常投影现象，并非原文丢失或条件已生效。

## 最后稳定代码版200层离线结果

两份报告均`implementationStableDuringAudit=true`，报告列出实读代码SHA-256；原缓存前后SHA-256相同、网络尝试0。

| 项目 | 实测 |
| --- | --- |
| 完整归档 | 200层，13,833原段，687,853字符 |
| 来源身份不一致 | 0 |
| scope结构/引用有效 | 200/200，包含合法unbound，不等于200可玩 |
| 实际绑定局部 | 154；其余46 unbound，完整名单见矩阵 |
| 观察／知识／未到达单位 | 6,642／2,081／1,147 |
| 原段完整保留＋进入SceneCard | 均200/200，0失败 |
| 逐字来源支持问题 | 0 |
| 知识被标环境复核候选 | 0 |
| 已匹配却含排除role的重注入候选 | 0 |
| 介绍项目 | 1,525，逐字证据不一致0 |
| 缺标准来源介绍 | Level944、405.1、61三层 |
| 最终writer少于4条 | C-30.k为3条、Level944为1条；不是正文质量验收 |
| 当前观察anchors少于4条 | C-299、944、C-917、C-266 |
| 原图片引用 | 136；只是引用，不等于取得/许可/场景合格 |

主智能体修了共享层级ID文法：`Level C-30.k`与路径`level-c-30-k`同身份，**仍不等于父层C-30**。上述最后矩阵已在dot/路径hyphen亚层键之后复跑。真实C-30.k已绑定沙漠，有5个当前观察anchor，蓝砂沙漠资料回来了，不能继续说它因身份截断或档案为空而缺资料。最终只选3条，仍属于写作编译素材量的待复核，不可用幻造景物补足；同源段还有“当前低温＋另一层入场比较”和红光枯井＋跨层通路的混合材料，后续可在保父关系下提取当前完整子命题。

## 仍需明确保留的复核项

- 46 unbound不能靠目录顺序、文章人物位置或猜想填补；本批没有缩随机池掩盖它们。
- 20条“首条件”标记主要有“当前/当然”等宽正则误报；39条依赖句、5条父条件后件是复核候选，不是相同数量的已确认失败。真实剩余主体/旧探查/文内广告仍需要章节与来源角色复核。
- 206条最终派生未完全匹配同链原子来源。包括物理边界压缩等转换的链不一致；当前标签保守作为知识，不能称206条瞎编或已通过。优先携带明确派生unit/统一转换，再精审；不重新猜环境。
- 904个含规则词的完整原句不在当前短字符串包内，但全部保留在独立原段/适用关系中。该数字不是904条规则丢失，真正风险是调用方不使用独立适用关系。
- 许可、人影/文字/水印/原像素质量、路线连通和最终正文配图仍是不同验收项，源引用数量和角色通过不能合成三图合格证书。

## 证据与复验

- [Scope矩阵与逐层记录](evidence/artifacts/source-validation/turn-scope-200-2026-10-08-final.json)
- [完整资料、介绍、写作包与素材审计](evidence/artifacts/source-validation/source-materials-200-2026-10-08-final.json)
- 来源工作位最后相关测试：93项通过、0失败；覆盖scope、scene-source、knowledge-frame、writing-evidence、development-plan，不是最新全量构建证明。
- 脚本：`audit-turn-scope-offline.js`、`audit-writing-materials-offline.js`；指定客户端日期和报告地址即可只读复跑。归档hash变动或实现文件在过程中变动会分别校验/标注，不能用旧快照冒称新代码结果。
