# 参与贡献

## 提交方式

小范围文档或代码修改可以使用 GitHub 在线编辑并直接发起 Pull Request。本地修改请先建立自己的分支，完成检查后向主仓库提交 PR；不要直接推送主分支。问题反馈使用 GitHub Issues，PR 中说明修改目的、实际运行的命令及结果。

## 本地环境

使用 **Node.js >= 22.12.0**，运行 `npm ci` 安装锁定依赖。复制 `.env.example` 为 `.env` 并只在本机填写配置。启动和检查命令见 [README.md](README.md)。

提交前至少运行：

```bash
npm run check
npm run test:public
npm run build
```

`npm run test:public` 是无需私有资料的公开自包含回归，适合干净克隆和在线 PR。`npm run test:local-replays` 只选择 `test/local-replay-tests.json` 中的 68 个文件，需要原开发机历史 `artifacts/` 和 `.cache/`；没有这些资料不要把它当作公开检查。`npm test` 仍是原全量入口（公开测试加本地回放），缺少本地资料会诚实失败，公开套件通过不等于全量通过。

改动范围涉及完整验证链且具备本地回放资料时再运行 `npm run verify`。不要为通过检查而删除测试、放宽断言或改动无关依赖版本。

> **所有 `quality:*` 命令都需要真实模型额度并会产生消耗。** 只有任务明确要求真实模型验收、已获相应授权且本机已配置凭据时才运行，并在 PR 中如实说明。

## 隐私与公开证据

禁止提交 `.env`、真实密钥或密码、带签名参数的 URL、`.cache/`、`artifacts/`、玩家存档及其他本机私有状态。原始第三方抓取回执也不进入公开仓库。

确需公开文档直链证据时，只在 `docs/evidence/` 放置经过检查的净化副本，并在 `docs/evidence/manifest.json` 记录来源与哈希。不得上传完整原始目录；净化不能仅限于链接文字，必须检查公开文件本身。第三方文本、图片和引用仍须遵守原站条款及原始许可，具体见 [NOTICE.md](NOTICE.md)。
