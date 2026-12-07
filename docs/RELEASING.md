# 发布流程

给 dsh-mcp-anywhere 发新版本时照此执行。仓库：`a1417091141/dsh-mcp-anywhere`；开发目录即安装目录 `E:\py\dshw1\dsh-mcp-anywhere`。更新历史见 `CHANGELOG.md`。

## 0. 前置条件

- 本机 `gh` 已登录 GitHub 账号 `a1417091141`。
- 发版前把工作区改动整理干净：开发目录同时是 DSH 的安装目录，自更新会整包覆盖，未提交的改动会丢。
- 改插件后端代码（`src/*`、`server/*`）后要重启 DSH 才生效；`client.js` 改动刷新面板即可。
- **红线**：不要用 `taskkill /T` 杀 DSH 进程树——网关和更新脚本都在这棵树上（曾导致 DSH 崩溃）。重启 DSH 只停 GUI 进程（命令行不含 `server.js` 的那些），再用 explorer 拉起。

## 1. 改版本号（4 处，缺一不可）

以根 `package.json` 为准（面板与更新检查读它），其余保持一致：

1. 根 `package.json` 的 `version`
2. `server/package.json` 的 `version`
3. `server/package-lock.json` 的两处 `version`（顶层与 `packages[""]`）
4. `server/src/config.js` 的 `APP.version`

改 JSON 一律用 Node `writeFileSync` 写文件，**禁止** PowerShell 5.1 `Set-Content -Encoding UTF8`（会加 BOM，曾导致 DSH 启动崩溃）。改完对每个动过的 JS 文件跑 `node --check`，并同步更新 `CHANGELOG.md` 与 README / DETAIL 里的工具数。

## 2. 提交并推送

```
git add -A
git commit -m "vX.Y.Z: <本次变更摘要>"
git push origin main
```

本机连 GitHub 经常被重置（Connection reset），推送失败直接重试，一般 1–3 次内成功；重试前先核对远程状态，不要重复提交。

## 3. 打发布包（tgz）

必须经 staging 目录打包：排除 `.git` 与**根目录**的 `node_modules`，但**保留** `server/node_modules`（手动安装靠它直接运行）：

```
robocopy <源码目录> <staging目录> /E /XD "<源码>\.git" "<源码>\node_modules"
tar -czf dsh-mcp-anywhere-X.Y.Z.tgz -C <staging目录> .
```

校验（缺一不可）：

- 大小约 3.7 MB（若只有约 0.2 MB，说明 `server/node_modules` 被误排除）；
- `tar -tzf` 能看到 `server/server.js`、`server/node_modules/express`、`docs/images/`；
- **不要**用 `tar --exclude=./node_modules`：bsdtar 的 exclude 跨层级匹配，会连 `server/node_modules` 一起排掉（踩过坑，得到过 0.08 MB 的坏包）。

## 4. 发 GitHub Release

```
gh release create vX.Y.Z <tgz路径> --title "vX.Y.Z" --notes-file <发布说明文件>
```

- 发布说明按规范写全：新增 / 改进 / 修复分区、工具数变化、升级方式、已知问题（参考 `CHANGELOG.md` 本版条目扩写）。
- 同名 Release 已存在时用 `gh release upload vX.Y.Z <tgz> --clobber` 覆盖附件。
- 发完用 `gh api repos/a1417091141/dsh-mcp-anywhere/releases/tags/vX.Y.Z --jq '.assets[0].size'` 核对附件字节数与本地一致。

## 5. npm（可选通道）

包名 `dsh-mcp-anywhere`（无 scope）。发布只能交互式执行，需要验证器实时验证码：

```
cd E:\py\dshw1\dsh-mcp-anywhere
npm publish --otp=<当前 6 位码>
```

- 发布前先 `npm pack --dry-run` 检查内容：应包含 `server/` 全部代码（根 `package.json` 的 `files` 要含 `server`），且不含任何 `node_modules`。
- 用令牌发布时令牌必须同时满足：Granular Access Token、All packages 读写、勾选 Bypass 2FA，缺一分别报 403 / 404。
- **令牌不要贴在聊天里**；已贴过的去 npmjs.com 删除。
- 连续失败会触发账号临时暂停（suspended），出现暂停提示立即停止一切 npm 尝试，等自动解除或联系 support@npmjs.com，不要硬试。

## 6. 同步插件市场条目（awesome-dsh-plugin）

市场判断「有新版」看收录条目 `data/plugins/a1417091141__dsh-mcp-anywhere.yml` 里的 `tarball` 一行。每次发版后：

1. 在 fork 克隆 `E:\py\dshw1\awesome-list-work` 里更新该文件的 `tarball` 指向新 Release 的 tgz；
2. 改文件只用 Node 读写（UTF-8），**禁止** PowerShell `Get-Content`/`Set-Content` 往返（会把中文写成乱码）；
3. 只改这一行，提 PR 到 `awesome-dsh-plugin/awesome-dsh-plugin`（首次收录的分支已就绪时，直接在该分支上更新 tarball 即可）。

## 7. 发布后验证

- 面板「版本更新」点检查更新：能识别到新版本（本机已是同版本则显示无更新）。
- 需要实测自更新时：临时把本地根 `package.json` 版本改低一位，面板点更新，观察状态目录 `update-log.txt` 依次出现 `update start → downloaded <字节数> → files replaced → gateway restarted → update done`，且网关 `/health` 版本为新版本；测完确认版本号已随更新换回正式版。
- 自更新机制备忘（改 `src/update.js` 前必读）：更新脚本必须经 WMI（`Win32_Process.Create`）以独立进程启动，经 `.cmd` 垫片设置 `ELECTRON_RUN_AS_NODE=1` 并隐藏窗口；下载用 curl 断点续传多轮重试 + 精确字节数校验，gh / fetch 兜底。
