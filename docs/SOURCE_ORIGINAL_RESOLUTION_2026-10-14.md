# 主源原文件解析与缓存整改

仅后室网页项目的程序素材采集，不是下载媒体来规避界面显示限制。没有生成模型、付费、新账号、原图裁切/放大、玩家存档或原预算变更；没有接入另一宇宙的同号设定。

## 先核查出的真实缺口

永久主源实际有 201 份。整改前采集器只合并 gallery 与 IMG 记录，193 个候选；14 个明确的 Commons File 图片来源页没有通往原文件的解析。正常采集 CLI 仍读 200 项易淘汰热缓存，因此永久保留的资料不一定可采集。

三次直连 Commons 失败后检查到现有 Windows 7897 代理已开启；Node 未配置该代理。仅对本批明确白名单请求使用已有代理，不更改系统代理、全局环境或网络配置，不扫别的端口。

经代理获得真实官方 imageinfo 响应，发现其原文件 URL 已附带三个固定公共 utm 参数。旧“拒绝所有 query”策略把这些真实原文件也拒绝了。没有删任意参数或猜另一个尺寸地址。

## 实现

- `source-original-resolver.js`：从本主源已保留的 Commons 桌面/移动 File 链接建立带 canon、层级、原页、完整归档指纹和链接索引的引用。只请求官方 imageinfo；严格匹配文件标题、文件命名空间、原文件名和原始 upload 路径，拒绝 thumbnail/archive、异文件、错误 MIME、签名查询及伪造归因。
- 保留官方完整 JSON，即使解析拒绝也留取证。原图的作者、署名、声明许可、许可网址、文件页、API 页 ID 和响应指纹均记录；这些材料不自动授予版权或图文质量批准。
- 元数据缓存每次读回重验来源身份/原响应/hash/解析结果；坏 JSON 或错误归因不能被当作成功或触发隐藏替补。取消和期限覆盖 DNS、请求、停住的响应体及提交前检查。
- 共享源 GET/字节预算覆盖 metadata 与原文件，每跳单独计数。采集器可接受调用方更低的字节限制，不回填 10MB；原像素继续实际解码、MIME/尺寸/SHA 与官方 metadata 对照，再进入已有固定 SHA 存储。
- 公共 query 例外仅允许 upload.wikimedia.org 的原文件路径及 exact 三键：`utm_source=commons.wikimedia.org`、`utm_campaign=imageinfo`、`utm_content=original`。重复键、其他参数、签名、别站或缩略路径仍拒绝，原 URL 保留。
- 正常 CLI 改读永久档案，默认零 HTTP 读取已封存的原文件 metadata；`--live` 没有暗增 metadata 预算。两份实际原文件已原样发布到正常来源缓存，保留实际抓取时间，不伪称新的网络下载。

## 实际请求账

| 阶段 | 计数 | 实际结果 |
| --- | ---: | --- |
| 未适配代理的首次 metadata | 3 GET 尝试 | 连接失败，0 响应字节，失败记录保留 |
| 显式现有代理及协议取证 | 4 GET | 均 HTTP 200；旧 query 规则拒绝，原失败不改写成成功 |
| 修复后官方原文件信息 | 3 GET | 得到实际尺寸/bytes/作者/声明许可；不是质量批准 |
| 两种来源形态原文件 | 2 GET | 两张完整原生 JPEG，均固定 SHA 保存 |
| 合计 | **12 / 15 GET** | **2,212,853 响应 bytes**；最大单份 1,702,346 bytes；低于本批 30MB / 每份 5MB 上限 |

正常 [两种原文件实时验证](evidence/artifacts/source-validation/2026-10-13T20-41-39-877Z-source-original-assets.json)；[重启/断网原样复用](evidence/artifacts/source-validation/2026-10-13T20-55-22-310Z-source-original-assets.json) 增量 GET 0、metadata GET 0。

| 原来源 | 实际原图 | 原像素 SHA | 状态 |
| --- | --- | --- | --- |
| Level 68 已保留的 [Commons 文件页](https://commons.wikimedia.org/wiki/File:Interior_of_recreation_hall_and_the_movie_theater._Columbia_Steel_Company,_Columbia_Mine,_Columbia,_Carbon_County,_Utah._-_NARA_-_540498.jpg) | 3000×2415；1,702,346 bytes | d37d638a667aaa0f245de9fbc03cc740752c40b7d4896cd3aea397ee26c6db77 | 官方 metadata 声明作者 Russell Lee、Public domain、NARA；独立看图发现底边手写档号及场内英文，不得称文字/水印合格，不裁边 |
| Level 37 已明确列出的 [站内原文件](https://backrooms-wiki.wdfiles.com/local--files/level-37/Poolrooms-1.jpg) | 1748×2185；493,369 bytes | 1dae05d6281b865336b76e68ef097b25a06c19ff0b2e68e3257379eddef97f36 | 原样取得；不称同一现场三机位或本轮全文一致性已通过 |

实际另有：Level 922 原文件 4239×3156、6,682,592 bytes；C-917 原文件 3766×5649、16,948,742 bytes，超出本批每份上限，均未下载。Level 313 第一张原文件仅 757×540，本身不达尺寸，不放大。这些缺口保留，不能用 JSON 解析通过冒充三图可用。

## 固定回归与交接

`test/fixtures/source-original-resolution-v1/` 固定了两个真实主源原记录、完整官方响应、两张未改原图及 manifest：JSON SHA `7ddec7c63a169b00f9c7aaf072e0033bc39524071bfee028277bcca2afc881eb`。不是合成色块或模拟图片。

[64 项相关测试](evidence/artifacts/source-validation/source-original-regressions-20261014.log) 全部通过、0 失败/跳过；新增 13 项覆盖真实像素/原页/API、两种链接形态、特殊 query、错文件、跨 canon、篡改/坏缓存、停住的响应体、总请求/bytes、更低上限和 CLI 不依赖热缓存。测试不发外网或模型请求。

当前全 201 主源干运行有 209 个候选地址、14 个 Commons 引用、3 份已保留官方原文件解析、11 个未解析引用；不是 209 张已取得、已授权或合格图片。正文前的局部取证/路线封存、完整最终正文、原地同场三视角、人物/OCR/构造和联合审核仍按原规则执行。

最小接法：用 `collectSourceOriginalReferences` 取得当前层级的明确来源引用，再在同一本源请求/字节账中调用 resolver；将结果传入 `collectSourceAssetCandidates({ originalResolutions })`，随后使用现有 acquirer。默认先读当前同源缓存；失败不能改随机层级、玩家进度或重开旧账。正式网页入口由根协调者整合，本组未改 backrooms、正文、审图或实验 renderer。

**本批完成的是原文件获取/归因/缓存基础，并非“全部游戏图片已修好”。** 两张都保持 approvedForDisplay=false，仍需完整质量和全文对照；官方 Public domain 声明亦不代替既有图像专属许可验收。

## 后续离线整合复核

root接手确认新增约束已实际落地：官方原文件路径必须为hash/hash前缀/单一文件名的exact形态，拒绝编码分隔符、API、thumb/archive和任意子路径。assertOriginalResolution、collector的归因附加与缓存均比完整6字段身份，不能靠重算checksum把同URL署名移给另一canon或loreHash。URL原字节可以共享；归因、许可、质量与场景证书不共享。

所有阶段合并后的 [单一请求/字节账](evidence/artifacts/source-validation/2026-10-13T21-12-56-231Z-source-original-complete-ledger.json) 含初次3失败、4次代理协议取证、3次修后metadata和2次原文件，共12/15 GET、2,212,853字节；合并本身新增网络0。没有以最终下载阶段的2次计数替代整批12次。原五份报告与两张原像素SHA未改。

| 调用位置 | 当前接入范围 | 未完成边界 |
| --- | --- | --- |
| 正常素材采集CLI | 永久201档案、已有同源原文件metadata、实际bytes/尺寸/SHA缓存与更低上限 | 默认0HTTP；没有偷偷增加metadata在线额度 |
| 原字节只读接口/retained审核存储 | 按SHA送达实际原文件 | 存储/可访问不提供署名或场景批准 |
| 正式网页buildSceneImages | 仍为既有官方候选通路 | 尚未调用新resolver，须由root在原预算与质量规则下整合 |

最新代码已包含上述拒绝回归并进入root的1551项完整复验；整体验收与下一步见 [当前记录](VALIDATION_2026-10-14.md)。来源智能体后续因调用额度限制停止，没有追加网络或购买额度。
