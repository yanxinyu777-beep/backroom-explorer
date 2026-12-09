# 行程图片公共接口接入记录

日期：2026-10-08。纯网页整改；只做已获授权的来源行程接口。原地回合仍走原有同场景三图审核，随机层级池不变。未调用真实正文、图片生成或视觉模型，也未改玩家进度/服务进程。

## 接口

`server/images.js` 显式导出 `verifySourceItineraryImageSet`，不会因缺图默认切换成行程：

```js
await verifySourceItineraryImageSet({
  route,                 // 正文前程序结算并封存的三节点、两连接
  finalScene,            // 含未修改原 narrative 的最终 scene
  finalText,             // buildCurrentSceneFinalText(finalScene)
  finalTextDigest,       // currentSceneTextDigest(finalScene)
  narrativeNodeBindings, currentEvidenceByNode, completedTransitions,
  loadAsset, signal     // 仅服务端可信原图读取器，不接客户端路径/新URL
});
```

同一最终稿的摘要与浏览器指纹共用既有正文/局面/状态/changed 归一化及去重拼接。新 helper 在 `semantic-gate.js`，原 `buildImageSemanticContract` 同样改用 helper，摘要规范不变。

入口先核对来源/路线/核心事实证书，再重新运行正文行程 occurrence verifier，验证原正文范围，而非相信客户端说已经走过。三张原图的实际文件重新解码并核对SHA、原尺寸；逐图本地质量、人物检测和疑似文字/水印检查不能省略。不同节点分别核对自己的材料，不能合并三处物件白名单。

随后一次视觉请求携带三张原像素、每节点所见正文/完整局部材料及整段行程。核心事实需逐条实际所见取证；人物、可读文字、水印、不能确认的节点状态或核心事实均拒绝。整路线还检查节点顺序、两条连接已经完成，不把未来计划或回忆当到达。

不同节点可以有不同几何和明暗，不要求它们冒充同一房间。**各节点内部的像素事实与对应正文仍然必须吻合**，没有把未知水深、扶手材质/承重或照片真实邻接认成事实。

## 成功和失败

成功只返回完整三图：现有 `qualityVersion / semanticContractDigest / finalTextDigest / finalTextFingerprint / joint-reviewed` 字段保留，另带 `mode=source-itinerary`、逐图节点/路线摘要、实际正文 `narrativeBinding` 和图像专属 `credit`。三图共同绑定整路线与最终稿，每图另有节点契约摘要。

同一张合法起点原图可在续回合再用，但重新校核最终稿/路线/像素与语义；旧合格字段不能沿用。新入口不按“上一回合用过”排除合法原像素。

任一步失败抛不可自动重试的失败结果，不返回半组合格集，不改路线、编旅行迁就图片、换低质图或修改玩家进度。格式错误只允许原行动预算内一次定向协议修正；语义失败不会机械重发请求。使用同一免费视觉模型和总请求账本，不引入付费方案或备用正文模型。

新模式被明确排除出旧 `isTrustedOfficialSceneSet` 与原地 `reviewVerifiedSceneImageSet`，防止跨节点合格标记反流成同场景免检许可。

## 当前证据边界

- 图片相关 119 项离线测试通过，0失败（含新增8项行程视觉协议检查、9项公共API联测和1项原地防串用检查）。
- 文学 verifier 已接入公共API：新增9项入口测试及6项 occurrence 测试合计15通过。验证了原UTF-16范围、三处段落位置、现有 `hasCurrentImageCertificates` 最终稿兼容、图像专属署名，及合法续回合起点原图重新验核/重新绑定。
- 反例包括旧稿/旧范围/伪已到达、错文件hash、人物检测缺失或故障、疑似文字/水印、NaN或低分、缺核心取证/未完成连接、过期视觉摘要、取消。失败无半组图或路线替换。
- 新入口已经可调用，但不默认启用；离线接口通过不等于真实产品路线、三张图片或小说质量达标。
- 上述测试使用明确标注的合成夹具、模拟人物检测和模拟HTTP响应，不能作为真实三图或小说质量合格证据。
- 无真实模型HTTP、无付费调用、无服务重启、无存档修改。真实原图与真实正文/三图联合人工验收仍由主智能体完成。

不把Level 37隔离小样当生产白名单；其他层级没有完整来源/实际图像/通行证据时，此接口不能替其编造。
