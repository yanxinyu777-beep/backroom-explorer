# 后室探索

本地网页文字冒险。双击 `start-server.cmd`，或在本目录运行 `npm start`，然后打开 <http://localhost:3001/>。启动时会检查网页构建是否为当前版本。

## 目录

- `src/`、`server/`：网页和服务端源码；`dist/` 是服务实际提供的网页构建。
- `data/`：层级信源档案、获取凭据和图片署名；`scripts/`、`test/`：维护工具和回归测试。
- `docs/`：实施与验收记录。早期报告集中在 [2026 年 7 月归档](docs/archive/2026-07/)，当前状态见[项目验收记录](docs/FINAL_CAMPAIGN_2026-11-19.md)。
- `artifacts/`：测试结果和追溯证据。部分回放会读取这里的历史原件，不能按目录整批删。
- `.cache/`：除了可重建缓存，还存有生成账本、续接记录、层级资料和原始图片。清理时只处理已确认的临时项，不清空整个目录。`.env` 是本机配置，也要保留。

## 项目介绍

后室探索（Backroom Explorer）是一款以后室题材为背景的本地网页文字冒险。玩家从随机层级开始，通过自由输入行动推进探索；React/Vite 网页与 Node.js/Express 服务端协同提供流式叙事、场景配图、进度恢复和可追溯的层级资料。

本项目公开的是源码、维护工具与经过净化筛选的文档证据，不是已经部署的在线游戏。运行正式游戏功能所需的上游模型额度、网络和本地资料由使用者自行准备；历史文档中的验收结论只代表其记录时点。

## 核心特性

- 随机层级开局、自由行动和连续探索，并保留失败时的进度保护。
- 流式文字叙事与按场景组织的三图展示。
- 层级信源档案、原文定位、图片来源及许可信息追踪。
- 开局、行动、刷新恢复与断线重连等网页流程。
- 语法检查、自动回归、生产构建和分主题维护脚本。

## 环境与安装

需要 **Node.js >= 22.12.0** 和 npm。安装锁定的依赖：

```bash
npm ci
```

复制 `.env.example` 为 `.env`，再按实际使用的服务填写本机配置：

```bash
cp .env.example .env
```

Windows CMD 可使用 `copy .env.example .env`。`.env` 已被 Git 忽略；不要提交真实密钥、密码或带签名参数的临时 URL。

## 启动

生产模式启动：

```bash
npm start
```

启动前会检查网页构建是否为当前版本，然后打开 <http://localhost:3001/>。也可以双击 `start-server.cmd`。

开发模式同时启动 Vite 网页和服务端：

```bash
npm run dev
```

开发网页默认使用 <http://localhost:5173/>，API 使用 3001 端口。启动服务本身不等于真实上游验收；配置真实服务后，游戏回合可能产生模型请求和费用。

## 检查与构建

```bash
npm run check             # 服务端、相关源码及测试分轨脚本语法检查
npm run test:public       # 公开自包含回归，适合干净克隆和在线 PR
npm run test:local-replays # 68 个依赖原开发机历史 artifacts/.cache 的回放测试文件
npm test                  # 原全量入口：公开测试 + 本地回放
npm run build             # 生成生产网页构建
npm run verify            # 完整检查、原全量测试和生产构建
```

`npm run test:public` 不需要私有资料或 API 密钥。`npm run test:local-replays` 需要原开发机未公开的历史 `artifacts/` 和 `.cache/`；清单及每项原因保存在 `test/local-replay-tests.json`。`npm test` 保持原全量入口不变，没有这些本地资料时会诚实失败；`npm run verify` 也包含该全量入口。公开套件通过不代表原全量测试通过。

> **警告：所有 `quality:*` 命令都会调用真实模型并消耗真实额度。** 不要把它们当作离线检查，不要在公共 CI 或批量脚本中默认运行；只有明确需要真实模型验收、已配置本机凭据并接受额度消耗时才单独执行。

## 公开协作

问题反馈和功能建议请使用 [GitHub Issues](https://github.com/yanxinyu777-beep/backroom-explorer/issues)，代码或文档修改请通过 Pull Request 提交。小改动可直接使用 GitHub 在线编辑；本地开发请从自己的分支发起 PR。环境准备、离线检查及公开证据边界见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文档与公开证据

- `docs/` 保存实施、审计和验收记录；早期报告集中在 [2026 年 7 月归档](docs/archive/2026-07/)，当前状态见[项目验收记录](docs/FINAL_CAMPAIGN_2026-11-19.md)。
- [docs/evidence/](docs/evidence/) 保存 README/docs 直接引用的本地 `artifacts/` 文件之公开净化副本，链接使用 GitHub 可解析的相对路径。
- [证据清单](docs/evidence/manifest.json) 逐份记录源路径、公开路径、复制前后 SHA-256 和净化情况，便于核对哪些公开副本与原字节不同。
- 原始 `.env`、`.cache/`、`artifacts/`、玩家存档和原始第三方抓取回执仅保留在本机，不随公开仓库上传；公开副本也不能替代原站授权或真实模型验收。

## 许可证与第三方内容

项目代码采用 [ISC 许可证](LICENSE)，版权主体为 `2026 backroom-explorer contributors`。

`data/`、`docs/` 和公开证据中可能包含第三方 wiki 文本、图片、引用与获取记录。这些材料的权利仍归原作者或其他权利人；ISC 许可证不会自动覆盖第三方内容，复制、修改或再发布时必须遵守原站条款及各项原始许可。详细边界见 [NOTICE.md](NOTICE.md)。
