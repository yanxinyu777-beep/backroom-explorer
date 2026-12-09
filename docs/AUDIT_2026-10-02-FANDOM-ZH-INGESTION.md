# 2026-10-02 中文 Fandom 资料通路审计

用户指定 `https://backrooms.fandom.com/zh/wiki/Backrooms_Wiki` 或 `https://wiki.backroomszh.org/`。这不是 Wikidot 中文站只读代理，不能把同编号 Fandom 层级视为 Wikidot 同一设定的额外段落。

现有 `server/fandom.js` 存在四个确定问题：默认请求英文 `/api.php` 与 `/wiki/Level_n`；摘要硬截到 900 字符，章节硬截到 420 字符；只保留 4 个章节；解析前删除 table、figure 和 gallery。正文输入若依赖这份补充，会失去后半页规则、区域与入口出口，图片也没有保留。函数使用全局 fetch，真实抓取失败不容易用确定性测试复现。

本环境只读请求结果：`wiki.backroomszh.org/` 与 `/api.php?action=query&meta=siteinfo&format=json` 均返回 403，正文为 Miraheze 的 `Checking your connection`；Fandom `/zh/api.php` 在 6 秒内未完成。网页查询工具访问 Miraheze 同样 403、Fandom 首页 restricted。以上只证明当前网络路径不可用，不证明站点没有资料，也不把防护页当作后室正文。

实施边界：本智能体只修改 Fandom 适配器及其测试。抓取以 `/zh/api.php` 为默认接口，中文正文检测失败时明确拒绝；没有英文回退。页面标识包含 `sourceId=fandom-zh`、`canon=fandom`、`language=zh` 和页面名，正文按完整段落、章节路径、来源 URL 归档，图片另保留 URL 与图注。只为界面生成短摘要；完整归档不可由短摘要替代。`fetchImpl` 可注入以覆盖超时、取消、403、防护页、缺页和英文返回。

root 负责资料库与 backrooms 集成：缓存键必须至少包含来源标识与页面名；每个游戏会话／层级明确当前选择来源，禁止根据相同 Level 编号混接 Fandom 与 Wikidot 规则。另一个源即使提供中文内容，也需先证明与 Fandom 的页面对应关系，不能默认当作可互换镜像。

成功定义分两部分：解析与请求契约可以用真实页面形状的 fixtures 验证；外部站点真实可达、章节完整率和现场语义质量需另外验证。当前没有真实抓取成功证据，不得用 mock 测试替代网络验收。

## 实施与接口验证

`fetchFandomLevelSupplement(slug, options)` 保留原签名，默认请求中文 `/zh/api.php`，没有英文 API 重试。返回顶层 `pageTitle`、`sourceId`、`canon`、`language`、`url` 和 `sourcePageKey=sourceId:pageTitle`。API 返回另一标题（包括 `/重写版`）时明确拒绝，不把转向页面装在原 URL 下；跨域或语言路径跳转同样拒绝。

`loreSource.version` 复用 `LORE_SOURCE_VERSION`。`entries` 每条有 `id`、完整 `section`、`sourceURL`；正文脚注标记通过实际链接目标关联 `footnoteIds`，脚注全文另存 `footnotes`，不会在现时场景中自动变成角色发言。表格另存 `headers/rows`，归档中的行保留列名与完整条件／结果关系，未按单元格切成互不相关的事实。图片保存实际 URL、图注、章节与来源；只有真实图片链接作为 `assetOriginal` 候选，File 说明页面不冒充图片本体，也不会推测性移除缩略图路径。

供其他中文 MediaWiki 适配器复用：

```js
parseChineseMediaWikiLevel(html, {
  url, title, sourceId, canon, sourceLabel, source
});

fetchChineseMediaWikiPage({
  apiUrl, pageUrl, pageTitle, sourceId, canon,
  fetchImpl, signal, timeoutMs, sourceLabel, source
});
```

通用请求函数要求调用方明确来源身份；`apiUrl` 为调用方构建好的完整 parse 请求，接口本身不会寻找英文备用或同编号其他 canon。`fetchImpl` 注入后可做确定性传输测试。归档不足预算时保留 `truncated=true`，调用方应拒绝把不完整归档当完整资料写入缓存。

验证命令 `node --test server/fandom.test.js server/lore-source.test.js`：19 项通过，其中新增／扩展 Fandom 契约 9 项。覆盖长段超过原 420/900 截断上限、超过 4 章节、嵌套区域、列表限制、表格绑定、命名脚注、图片图注、英文拒绝、防护页、403、缺页、取消、超时、重写版隔离、来源跳转与跨适配器身份。

追加版本与传输验收后同命令为 22 项通过（12 项 Fandom 契约）。Fandom 请求的 `prop` 显式包含 `revid`；API 实际返回的正整数 `parse.revid` 和 `parse.pageid` 分别保留为顶层及 `loreSource` 的 `revisionId`、`pageId`。缺失值不会编造，HTML 解析接口本身没有修订号时也不会自行推测版本。

API 响应体设置 4 MiB（4 × 1024 × 1024 字节）硬上限：先拒绝超预算 Content-Length，再通过 `ReadableStream.getReader()` 累计实际响应字节，超限立即取消读取，在预算内完成后才解析 JSON。UTF-8 使用流式解码，跨数据块的汉字不会损坏。总请求超时和外部取消信号贯穿响应体读取；收到响应头但正文持续卡住也会取消 reader 并失败。原有仅 `text()` 或 `json()` 的 mock 接口继续支持，接受数据前检查 UTF-8／序列化字节长度；只有生产 Fetch 的流式通路能在完整载入之前检查预算，mock 的非流式接口不会被误称为流式限流证明。

对应新增回归验证修订号与页面号、归档字符数一致、中文跨块解码、流超限主动取消、Content-Length 预检、text/json mock 超限拒绝，以及响应头之后正文超时。

未完成的真实验收：本环境 Fandom 中文站连接超时、Miraheze 中文站返回防护页；尚未获得新源的完整真实层级页。搜索索引摘要不能替代完整正文，mock fixtures 也不能证明当前外部接口可达。地区／章节与规则语义仍需在真实成功页面到手后逐项核对。
