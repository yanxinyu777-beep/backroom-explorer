# 来源原图采集实施与证据（2026-10-09）

下文主体保留素材子工作位的合并前交付快照。共享域策略已由root合并，最新结果见文末整合补充；旧163/487/329计数及“尚未实时恢复”不代表目前状态。

## 实际交付

新增通用模块 `server/images/source-asset-acquirer.js`、21 项测试、默认离线的 `scripts/acquire-source-assets.js`。未修改图片入口、正文、随机层级池或存档。

模块逐层合并已保留档案中的 `gallery` 与 `loreSource.images`，保留完整 sourceId、canon、levelSlug、sourcePage、archiveVersion。文件名、同号层级和图片列表次序不提供跨正典或位置关系授权。没有 Level 37 特殊分支。

复用现有 `fetchRemoteImage` 的受信任域名、DNS、公网地址、重定向和响应大小校验；复用 `createRemoteImageDiskCache` 与 `createSourceOriginalAssetStore`，不另建网络客户端、不启动服务、不导入 API 凭据。每批最多 3 份候选、2 个并发、3 次公共来源 HTTP、每份 10 MB、单份 20 秒、批次 60 秒；每一跳消耗同一本总账。没有机械重试，剩余候选不作为隐藏替补自动请求。

原始图片按实际像素解码、MIME、SHA-256、1024 × 932 下限验证。正文、图文语义、人物、水印等质量批准不属于本模块；`approvedForDisplay` 始终为 false。图片不裁切、不放大、不重编码。已验证原始 bytes 写入现有内容寻址存储，交付 URL 不会因上游刷新改变同一 SHA 的像素。

## 已修复的问题

- HTTP 200 的 HTML 与伪称图片的损坏字节分别识别，不再当作取得原图。
- 原始响应 MIME 必须与实际栅格一致；不会让共享缓存自动修正 MIME 的行为掩盖上游误标。
- 可解码但分辨率不足是单独的失败，不能因为存在图片地址就视为满足要求。
- 不同 URL 的相同像素只能算一份原图，不能算三机位。
- 公共跳转经过现有传输校验，且每跳共用总请求预算；私网、凭据链接、query URL 不跟随、不输出。
- 外部取消与批次截止时间覆盖排队、DNS、下载、像素检查和存储提交前检查。失败不产生展示批准。
- 逐图许可需要精确的来源页、正典、层级、保留的许可声明段落和对应文件列表。页脚、`true` 标记和另一个同号层级不能提供许可。
- 没有已证实许可的原图只能进入待审核候选，不会冒充已授权配图。作者、许可、原图链接、许可链接、改动说明、声明段的索引与 SHA 保留在证据中；未绑定声明保留索引与 SHA，可回溯原档案。

## 实测（不是模拟通过）

| 检查 | 实际请求 | 实际结果 |
| --- | --- | --- |
| Level 37 旧原图离线复用 | 0 HTTP、0 模型请求 | 3 个不同原始 JPEG 完整解码，1748 × 2185、1748 × 2480、1731 × 2289，总计 1,367,761 bytes，3 个逐图许可证据保留；固定 SHA 交付；仍未授予图文批准 |
| Level C-1581 新来源原图 | 3 次公共 GET、0 模型请求 | 初次保守 `maxRedirects=0` 策略下三图均遇到重定向；新原图取得 0，许可亦未保留；停止追加请求，没有换层或伪造成功 |
| 全 200 层来源地址干运行 | 0 HTTP、0 模型请求 | 163 个符合现有传输信任策略的逐层去重原图候选；仅检查前三份旧缓存的可得性，不能理解为已经抓取 163 张 |

三次真实 GET 后，已在离线测试中将 `maxRedirects` 改为 2，并证明合法公共跳转可以取得实际字节、每跳计入 3 次总账、私网跳转仍被阻断。未再发网络请求，所以不能宣称 C-1581 或其文件域已实时恢复。

证据文件：

- `artifacts/source-validation/source-acquisition-2026-10-09-offline.json`
- `artifacts/source-validation/source-acquisition-2026-10-09-live.json`（保留原始 0 跳转实测，没有改写为通过）
- `artifacts/source-validation/source-acquisition-2026-10-09-all-levels-dry.json`

验证：`node --test server/images/source-asset-acquirer.test.js server/images/remote-image-cache.test.js server/source-original-assets.test.js server/images.test.js`，39 项通过，0 失败；其中新模块 21 项。没有进行全项目终验，不替代 root 的合并验收。

## 全归档暴露的下一项入口整改

487 次链接出现被排除（包含同一链接在 gallery 与 lore 两处出现，不是 487 个独立文件）：

| 原因 | 次数 |
| --- | ---: |
| 原图域名不在当前图片传输入口中 | 329 |
| HTTP 且未有已建立的安全 HTTPS 别名，或非标准端口 | 95 |
| 缩略图而非原图 | 34 |
| 未展开模板占位地址 | 4 |
| query 或凭据链接 | 25 |

特定 Wikidot 文件域（如 `brsandbox-mini.wdfiles.com`、`brsandbox-pro.wdfiles.com`、`backroomssandboxcn.wdfiles.com`）已在真实归档中出现，但尚不在 `server/images.js` 的信任列表中。这可能使页面域到文件域的正常跳转被拦；C-1581 初次 GET 的实际目标未保留，不能断言它恰好跳到其中某域。

应由 root 在共享入口统一域名校验：只纳入已确认源地址需要的特定公开文件域，继续每跳 DNS/公网/协议/大小检查，不能泛化成允许所有域名。新模块的域名策略需要与共享入口同步，最好由入口提供统一纯校验函数，避免两处静态集合日后漂移。未在本子任务中越权修改共享入口或偷偷添加网络验证。

## 最小接法与边界

在当前层级及合法行动确定之后、写正文之前，调用 `collectSourceAssetCandidates({ archive, creditManifests, levelSlug: 当前层级 })`，再调用 `acquirer.acquire({ candidates, live: true, signal, deadlineMs })`，把这个批次的结果保存在本回合工作状态中。后续正文修订复用结果和同一请求预算，不重开来源请求总账。

`sourceAssetPreflight(report, { mode })` 区分“原始像素已取得”和“有逐图许可”：

- 原地仍必须补上同一物理场景三机位的证据，三张本层级照片不够。
- 已授权行程模式仍需局部画面观察、合法通行依据与正文前封存的路线；本模块不选择路线、不声称相邻、不默认安全水深。
- 最终正文必须再与实际图像语义相符。采集器不创建这些质量证书。
- preflight 描述此来源路径的能力，不能当作整个游戏随机池的白名单或自动删层依据。

因此当前已交付的是“可执行、可失败分流、可离线复用的原图获取基础”，不是“三张高质量图文配套全游戏已修好”。稳定原地三图仍无完成证据。

## root整合补充

- `server/images/source-host-policy.js`供共享传输及采集器共同读取；只增加归档中出现的确切公开文件域，不允许任意Wikidot域或忽略每跳公网检查。
- root另外2次源GET确认C-1581原图的302目标为HTTPS的`brsandbox-mini.wdfiles.com`，随后200；实际解码1284×766、187286 bytes。低于既有高度下限、逐图许可未知，仍未批准使用。证据保留在`source-acquisition-root-redirect-2026-10-09.json`，没有改写子任务初次3次请求失败记录。
- 当前200层干运行195候选、455次排除出现：221域不支持、171协议/端口、34缩略、4模板、25query/凭据。部分HTTP地址由“不支持域”移到“协议”桶，不代表又多171次网络失败；本次干运行HTTP0。
- 日后默认离线运行root跳转脚本写独立offline文件，不能覆盖原有真实网络证据。汇总读取`report.results`，显示实际计数而非空行。
- 最后独立复核修复共享URL-only进行中请求绕过新操作计账/取消的漏洞：bounded采集器显式`isolateContext:true`，不读写他人内存pending，仍复用已校验磁盘。显式0网络额度、0或负余时不再回填新默认预算；非法参数拒绝。新增11项零外网测试，相关51项通过，实网请求未增加。

完整产品接入与未完成边界见 [三路整改记录](TEAM_REPAIR_2026-10-09C.md)。
