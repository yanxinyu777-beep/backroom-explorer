# 已授权行程图片：专属模块实施与证据

日期：2026-10-07。范围：已获主智能体批准的纯API、Level 37隔离开发小样与离线回归；未接正式游戏入口，没有真实模型请求，没有合格三图证书。

## 1. 实施文件

- `server/images/source-image-route.js`：路线编译、实际像素解码、计划完整性与最终正文分组绑定。
- `server/images/source-image-route.test.js`：协议夹具和否决案例；夹具不是文学或真实图片验收。
- `server/images/source-route-catalog.js`：通用观察/许可/来源清单编译，以及显式隔离的Level 37真实文件加载器。
- `scripts/check-source-image-route.js`：只读本地原图/资料诊断；主框架可显式提供结算与正文绑定文件，脚本不替它补值。

未改公共backrooms、图片审图/抽取、正文、账本、契约、前端或服务进程。

## 2. 最终接口

```js
await compileSourceImageRoute({
  sourceIdentity, actionAuthority, currentNodeId,
  frames, selectedFrameIds, routeEdges, connectivityRefs,
  planningStage: 'before-prose', operationId
});
assertSourceImageRouteIntegrity(route); // 同步，供写作/适配层复用
createSourceRouteReviewGroups(route, {
  narrativeNodeBindings, currentEvidenceByNode,
  completedTransitions, finalTextDigest
});
```

编译是本地纯计算，`frames.assetBuffer`必须是真实像素；按SHA256核对，再以sharp实际解码栅格并核对原尺寸≥1024×932，不仅看metadata布尔或文件头。不会请求提供商，也不把用于验证的16像素解码输出存成游戏图片，原文件没有裁剪/重编码。

每个frame还需要：sourceIdentity、frameId/nodeId、sourceUrl、assetHash/width/height、同图同区域confirmed的localFacts、coreFactIds、图像专属credit。输出steps去掉Buffer，保留实际文件验核结果、事实、信用和程序结算。

### 程序结算由主框架给，模块不能替玩家选路

`actionAuthority.canTraverseLocalRoute`与`matchedCurrentNode`均须true，且起点nodeId精确匹配；观察或只打算移动不能进入行程。

每步最小`programSettled`：

```js
{ status: 'settled', authorized: true, positionText, consequenceText? }
```

如果另有visited/nodeId，也必须分别true且与节点一致。catalog不会填这些值。

三步/两条边属于三个不同局部节点。每条边要求`passability:'settled-safe'`、`entersUnknownDeepWater:false`、`programSettled.traversed:true`和正确顺序/连接引用。

程序实例连接的authority为`program-selected-compatible-layout`，还需：

```js
localInstanceAuthority: {
  kind: 'program-local-instance', scope: 'current-route',
  decisionId, sourceIdentity, basisRefIds
}
```

该依据只能引用已审核为general-layout且允许局部实例化的同源连接材料。若称原文固定路线，必须有匹配两端的explicit-connection引用，不能拿“房间走廊相连”冒充具体照片真实邻接。

## 3. 状态及证书边界

- 编译输出`version:'source-image-route-v1'`、`mode:'source-itinerary'`、三steps、两transitions、routeId/digest和初始reviewGroups。
- 路线及嵌套数据封存、SHA内容绑定；改变终点、连接、像素或源事实后，旧摘要不能继续绑定正文。
- 状态永远先为`planned-unreviewed`；`validation.sceneQualified=false`，没有qualityVerified，不授予展示许可。
- 正文绑定须三个节点实际经历的独立验证材料和两条已发生连接。仅关键词/将来计划不够；绑定须同source、node、routeDigest和finalTextDigest。
- 最终文字摘要兼容既有24位SHA摘要或完整64位SHA；图片/路线SHA仍为64位，不接受任意标签或FNV代替。
- 分组输出`pending-pixel-semantic-review`，不同节点几何允许不同，各组内部仍同局部场景。像素/人物/水印/语义/文学及最终保存由主框架继续验收。

## 4. 真实素材与独立诊断

Level 37加载器读取同源完整lore、媒体观察记录、图像专属CC-BY-SA4.0信用清单与四张真实原JPEG。原数据的任意localFile路径不被执行，按稳定公开URL的哈希定位专用缓存文件。引用原文段落以SHA绑定，图库中没有、许可未知或文件hash不符则拒绝。

小样的核心差异为：图1圆柱+矩形亮斑；图2扶手+曲面墙；图3圆拱+台阶。白砖、水色、水纹、明暗保留为完整图像事实，不强迫正文每段再次播报。温水/深水风险属于原文知识，不由照片猜；水深、扶手材料/承重、窗口及真实邻接等仍未确认。

已执行专属脚本，证据：[真实catalog诊断](evidence/artifacts/image-validation/2026-10-07-source-route-catalog.json)。结果四文件实际完整解码，尺寸、字节数与之前SHA逐张一致；真实模型HTTP为0。未提供程序结算，所以routeCompiled=false、approvedSceneImageCount=0，未把素材诊断当作三图完成。

## 5. 离线验收及局限

专属13项测试通过，覆盖未经授权移动、起点不匹配、事后选路、混canon/错SHA/许可未知、伪尺寸/坏栅格/低分辨率、未知深水默设安全、假固定邻接、边顺序错、源引用被改、未来/倒序正文、缺核心取证、终点后改路线和最终稿摘要串用。

当前仅支持三不同局部节点的行程；原地三张同场景不归此模块，仍待原路径解决。四幅素材是隔离小样，不是全游戏路线覆盖，也不能因此缩小随机首层池。程序如何取得合法安全通行实例由主智能体结算，不是照片或本模块证明。

主框架仍需接入：同一source/local-instance事实包、完整事实与动作验证、真实小说小样、分组像素语义审查、署名显示、原子提交及全局验收。已有recentImageIdentities排除策略需区分同节点兼容复用和无关旧图，避免合法续回合起点因上一回合用过而被排掉。

本记录只证明输入验证与接口实现，不证明文学质量、真实通行或三图语义合格。
