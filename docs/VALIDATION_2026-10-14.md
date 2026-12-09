# 2026-10-14 继续整改：真实样板、预算内审校与原文件

本阶段已实施、出图及校核；整体产品目标仍未完成。网页继续是网页，不是 Electron 或3D游戏；三图样板没有接入正式回合，不改玩家正文或存档。

## 当前结果

- 当前服务 <http://localhost:3001/>，后台 PID 39128，健康 ready，唯一正文提供方 Spark Ultra-32K。正文契约21、校核v18；介绍17/来源v17不变。后台替换前确认是本任务持有的旧进程、无活动连接且账本没有近期写入；替换前后及完整校核后账本 SHA 均为 `7e7b0a79…2badaed`。
- 最新完整源码检查、**1551项测试、0失败/跳过、生产网页构建通过**：[完整记录](evidence/artifacts/service-validation/verify-20261014-final-source-sentence-material.log)。1550/1492等旧记录保留，不替代本批结论。
- 实际运行桌面1280×960/手机390×844资料页，源宇宙隔离、原文展示、隔离存档未变、页面错误0、模型/外部请求0：[网页实测](evidence/artifacts/source-validation/primary-source-product-live-2026-10-14T01-46-44-437Z/validation.json)。实际两个源API的12份逐段知识凭据匹配，永久原文未改：[运行来源核对](evidence/artifacts/source-validation/2026-10-14T01-49-53-441Z-runtime-source-live.json)。这不是玩家当前浏览器的观察，也不是新游戏回合验收。

## 图片：已实际出图，但未批准摄影质量

![新版全景](evidence/artifacts/local-scene-sample/2026-10-14T01-40-43-080Z/01-wide.png)

![新版凝露特写](evidence/artifacts/local-scene-sample/2026-10-14T01-40-43-080Z/02-tile-detail.png)

![新版洗手台](evidence/artifacts/local-scene-sample/2026-10-14T01-40-43-080Z/03-basin.png)

三个独立原生1024×1024机位，同一83对象场景；不是一图裁三张、不放大。此版采样1024，比前版512增加；光照、物件布局不靠新增窗户、镜子、家具、污渍或道具改变。三张实际耗时70.520/88.723/83.511秒，总242.754秒；只是此机实验值，不是游戏完整回合的速度承诺。图片实验的生图/审图模型、外部和付费请求0、存档写入0。

源原档 `d34472…b09ad`。新增泛化支持检查：浴室/浴缸/洗手台家族不能自动借用其他来源的洗护用品、柜子或凝露法则；必须各自有当前观察或明确沐浴前/湿度条件原文。柜子只画关闭状态。凝露是实验明确选择的来源允许高湿样态，不冒作玩家目前的湿度或触发沐浴。其他来源不足会停止，不拿编号白名单或C-770图片兜底。

完整说明、世界、几何、代码字节、材质/光运输版本与三图 SHA 在 [manifest](evidence/artifacts/local-scene-sample/2026-10-14T01-40-43-080Z/manifest.json)。实验 caption 与来源范围绑定，但 `approvedGameText=false / productionEligible=false / grantsImageApproval=false`；不能把说明指纹一致称作已完成正式小说全文图文审核。

### 实际改动与证据边界

1. 镀铬法线反射率、BVH和既有发光面/计光修复保留。按 [Heitz原论文](https://jcgt.org/published/0007/04/01/paper.pdf) 与 [pbrt官方微表面说明](https://pbr-book.org/4ed/Reflection_Models/Roughness_Using_Microfacet_Theory) 改可见法线抽样，同时更新完整混合PDF和两向MIS；没有只换抽样而沿用旧概率。
2. 真正同机位、同BRDF/光/几何、512采样、两个独立种子的前后原始辐射对照：[实际A/B](evidence/artifacts/local-scene-vndf/2026-10-13T21-15-47-841Z/manifest.json)。白炉个别金属掠射方差降低41.4%，**但该近景全图方差只下降约0.0965%**；墙面/柜体部分还略增。均值在实测抽样误差内，不冒称成片明显降噪或证明所有路径完全无偏。
3. 加入连续、有像素足迹限制的光洁釉面微结构，去掉会显成颗粒的离散粗糙度格点；不改变颜色，不加入脏污。高度上界4.45微米、坡度上界约0.0072，参数是有界美术解释而非文档测量数据。4项梯度/连续性/限带/源码回归通过。真实GPU编译该同一函数与CPU参考最大差约1.31e-6：[白炉与微结构实测](evidence/artifacts/local-scene-energy/2026-10-14T01-34-21-290Z.json)。微结构函数核对**不等于完整着色法线能量验收**，曲面坐标连续性、实际器具造型仍需进一步复核。
4. 新代码三机位×1,048,576原生像素 BVH与线性主光线法线/深度差0：[实际GPU几何对照](evidence/artifacts/local-scene-bvh/2026-10-14T01-35-18-313Z.json)。不能扩张为所有间接RGB路径等价。
5. 旧样板曾把未运行的人物检测写成通过，已明确更正并保留旧报告。通用质量函数现不因缺少语义合同跳过实际人物检测；实验显式记录真实SHA/尺寸/固定本地模型结果，白色策略来自同源阶段而不是写死浴室句子。新三图的 [完整本地检查](evidence/artifacts/local-scene-sample/2026-10-14T01-40-43-080Z/native-inspection-2026-10-14T01-51-36-337Z.json) 均 checked=true、people=[]，OCR/尺寸/重复/共有白面检查通过；仍保留 `textAbsenceCertified=false / semanticReviewRequired=true / independentlyQualityAccepted=false`。

已实际查看三张。噪点较上一版少，近景金属和瓷面较自然，但器具仍过于理想化、柜体边缘过直，仍有建模感。没有接入游戏，不能宣布照片级或全部层级三图已解决。Level 0另已真实出512采样三图，只证明来源/材质通用输入，地毯与纸面质感仍不合格。

## 正文：少量语病改句，不追加总预算

真实生成入口在事实/动作修订通过后，以原四次创作/六次HTTP/270秒内剩余名额校对最多三句。唯一完整原句、精确跨度及正文SHA绑定；其他段落锁定，完整复验后才接受。诊断确立但修补新增动作/库存/事实错误时保留原稿和诊断，不沿用旧高分发布。

已授权同一物品名中的相邻重字仅能删一个，必须有诊断原词和本次 activeItems/明确结算目标印证；其他主语、动词、字节不变。不开放模糊动作相似匹配，目标变更和复合新动作仍拒绝。四次或六次HTTP耗尽记 `not_run_budget`，不能称审校已完成。整合回归实际发现审校补丁数组覆盖了公共历史的布尔 accepted；root修成独立 acceptedPatches，2项失败保留，后续64项相关复验通过：[最终定向回归](evidence/artifacts/service-validation/narrative-20261014-root-grammar-boundaries.log)。

本批唯一授权短审校真实Spark实测为 [3.728秒/1文字HTTP记录](evidence/artifacts/text-validation/short-sentence-live-2026-10-13T20-43-25-703Z.json)：识别“充饥霪雨”，漏掉“搜寻耗口舌”，偏好型理由不当作确定语病。不是新小说全文验收；未再请求模型。整体文学/P0-N03仍未关闭。

## 素材：原文件抓到不等于产品已可展示

完整12 GET（含3失败连接）、2,212,853响应字节，两个真实原文件3000×2415、1748×2185固定保存，离线重启新增GET0。[完整合并账](evidence/artifacts/source-validation/2026-10-13T21-12-56-231Z-source-original-complete-ledger.json)。Commons官方参数例外限定原文件hash路径和exact三键；归因必须同时绑定canon/sourceId/层级/原页/版本/完整源hash，重算普通checksum或同URL不能跨身份借用归因。

正常素材CLI已接永久201原档与同源metadata缓存；**正式网页buildSceneImages尚未调用新resolver**。既有原字节存储/只读接口可供审核，但署名/声明许可/场景质量不从URL字节缓存继承。剧场扫描片有档号和英文，仍未放行；泳池图也不是一组同场三机位。详见 [原文件整改](SOURCE_ORIGINAL_RESOLUTION_2026-10-14.md)。不能把抓取成功冒作可玩回合成功。

## 保持未完成的下一步

- 样板的器具造型、曲面微结构/法线与间接反射截断核查；不能用无限增加采样代替资产质量。
- 同源原文件缓存接入正常候选通路，保持来源身份、许可、原像素/全文审核及原预算；不暗增抓取次数。
- 统一实验sourceId与canonical canon字段，完成真实当前阶段/动作/正文与几何输入的语义绑定；两种家族和说明hash不能冒作全层级覆盖。
- 新真实Spark章节、正常三图行动，然后原10随机首层、20连续回合、至少5层各2回合/30合格原图验收。原玩家C-770待核没有恢复，旧账不重开；本地样板不计为这些正式验收数。

三个智能体均有实际代码和证据；后续因调用额度限制停止，root接手完成剩余回归、GPU核对、出图和服务更新，没有购买额度或增加付费图片方案。完整目标仍 active，不缩小完成定义。
