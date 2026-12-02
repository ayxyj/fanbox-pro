<div align="center">

<img src="public/brand-icon.png" width="88" alt="fanbox-pro 图标">

# fanbox-pro

**在同一个 Windows 工作台浏览文件、打开本地或 SSH 终端、管理 Git，并从企业微信接续 CLI 任务。**

![Windows 工作分支 1.0.5](https://img.shields.io/badge/Windows%20build-1.0.5-blue)
![Windows 10/11 x64](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4)
[![MIT License](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[GitHub 公开下载](https://github.com/ayxyj/fanbox-pro/releases) · [用户指南](doc/README.md) · [完整介绍与上手博客](doc/fanbox-pro-windows.md) · [变更记录](CHANGELOG.md)

</div>

## 版本与下载

**本文介绍 Windows 工作分支 `codex/windows-git-sync`**。程序与安装包版本固定为 `1.0.5`，同一个版本号的较早安装包可能没有内嵌终端的手动共享等功能，请核对对应构建。

| 你需要的是 | 获取方式 |
| --- | --- |
| Windows 工作分支的 `1.0.5` 交付包 | 使用本次交付提供的 `fanbox-pro-1.0.5-x64.exe`，或从对应源码构建。它没有作为新的 GitHub Release 发布。 |
| GitHub 已公开的安装包 | 截至 2026 年 12 月 1 日，最新公开 Release 为 [`v1.0.8`](https://github.com/ayxyj/fanbox-pro/releases/tag/v1.0.8)，下载文件为 `fanbox-pro-1.0.8-x64.exe`。公开标签和工作分支构建是两条记录，功能以对应源码或发布说明为准。 |

安装版已包含 Electron，普通文件浏览和终端使用无需单独安装 Node.js。Git 功能需要本机 Git；Claude Code、Codex、CodeBuddy 及各自的登录或模型配置需另行准备。企微 CLI 回调需要本机 PATH 中有可用的 Node.js。 该本地交付包未签名，请仅从可信渠道获取。

## 主要功能

| 场景 | 能做什么 |
| --- | --- |
| 日常文件工作 | 浏览多个磁盘，搜索、收藏和定位文件；预览代码、SQL、Markdown、HTML、图片等，在 Monaco 或 Markdown 编辑器中修改。HTML 支持软件内交互预览；依赖后端的页面仍需启动相应服务。 |
| 本地终端和 CLI | 在项目目录开 CMD / PowerShell，多标签，支持右侧或底部停靠。已安装的 Claude Code、Codex、CodeBuddy 可以从终端快捷入口启动。 |
| SSH 与远程文件 | 配置密码或私钥、跳板机和代理；在内置终端连接服务器。服务端允许时可使用 SFTP；支持在内置 SSH 会话中用 `rz` / `sz` 传输。 |
| 内置 AI 和 MCP | AI 对话可绑定本地或 SSH 终端，按会话控制执行。软件 MCP 配置自动加载到受支持的 FanBox 管理的本地 Claude 启动入口，不改写全局配置。 |
| 企业微信远程接续 | 已绑定账号可通过私聊新建本地会话、启动 CLI、接收可识别的确认和追问，并回复选项或文字。支持结果通知和按需查询；不会默认把终端刷屏逐行推到手机。 |
| Git 与定时任务 | 扫描多个工作区、查看当前分支和关注分支，安排同步或在指定目录运行 Shell / Claude Code / Codex 任务。 |
| 外观与桌面宠物 | 支持主题、独立编辑器配色、背景及桌面宠物。宠物可显示企微连接状态和有效用量；不代替任务状态或执行环境。 |

## 本次工作分支更新

- **侧栏与目录**：侧栏改为不挤压工作区的抽屉。右侧终端分屏时，手动拖动分隔条可保存目录区宽度；每次打开侧栏默认用该宽度。临时调整侧栏不会改动目录区，窄窗口只临时限宽。
- **终端与 SSH**：改善窗口变化、缩放和标签切换时的重绘；本地终端与 SSH 大量输出按渲染进度暂停和恢复读取，避免渲染队列持续堆积。SSH 连接失败不会同时误报“进程已退出”。这不是对网络往返时延的承诺。
- **企微与 CLI**：可在 FanBox 内嵌终端右键共享已运行的 Claude，只共享当前及后续可识别的待答问题，不重启 Claude。桥接从本机终端当前画面识别问题，依次转发连续追问；支持单选、多选及多行文字。回复前核对当前菜单和焦点，旧卡片、本机接管或无法确认时不会盲目继续输入。卡片失败可按文字详情回复，过期可用 `/retry` 重新读取当前问题。
- **导航与显示**：顶部后退和上级目录更容易区分；Git、定时任务和 Skills 页面可关闭并返回文件浏览；桌宠适配多屏和缩放，隐藏零值或无效的用量提示。

## 快速开始

1. **本地工作**：安装并启动 → 打开一个项目目录 → 选择文件预览，也可点“终端”在项目中运行 `Get-Location` 或 `dir`。
2. **多仓库**：打开「Git 仓库管理 → 工作区」，添加并扫描根目录 → 在仓库列表选择关注分支。默认关注 `master`；远端只有 `main` 时请明确选 `main`。
3. **SSH**：侧栏打开「SSH 连接 → 会话管理」，点击 `＋`，填写主机、端口、用户名和认证。首次连接请核对主机指纹。详见 [SSH 指南](doc/ssh.md)。
4. **企业微信**：在「设置 → IM 远程干预与通知」绑定机器人和接收账号。开启远程操作后，从机器人私聊发送 `/new demo`（`demo` 必须存在），再发 `/claude`、`/codex` 或 `/codebuddy`。先用不修改文件的任务验证，见[配置步骤](doc/wecom-setup.md)与[答题和接管](doc/wecom-commands.md)。升级后若要使用新桥接逻辑，请退出旧 CLI 后重新启动。

### 使用边界

- **Git 不强行覆盖工作区**：默认使用 `origin`；自动同步在满足条件时快进。存在未提交改动时仅 fetch，分叉时不自动合并、变基或重置。
- **定时任务依赖软件运行**：支持一次性、每天、每周、每小时、间隔和 cron，关闭软件不执行，也不补跑错过的计划。暂停不会中断已经启动的任务。
- **企微桥接不是 SSH 登录**：`/new` 创建独立的 Windows 本地终端，不会自动接管已有 SSH 标签。电脑与软件须保持运行；无法识别的 CLI 界面请回本机处理。
- **本地运行不等于所有数据从不离开电脑**：基础文件浏览不需要账号。连接 Git、SSH、模型或企微时，会与各自配置的服务通信；请按用途启用权限并避免转发敏感信息。

## 数据、升级与开发

- 配置、工作区和同步任务数据默认位于 `%USERPROFILE%\.fanbox-pro-win\`；已有桌面安装可能继续沿用 `%APPDATA%\fanbox-pro-win\`，新安装通常使用 `%APPDATA%\fanbox-pro\`。升级前先保存文件、结束不需要保留的终端任务并退出旧实例，必要时备份数据目录。
- 默认本地服务为 `http://127.0.0.1:4569`。开发测试可用 `GITSYNC_HOME` 指定独立数据目录，用 `GITSYNC_PORT` / `FANBOX_PORT` 覆盖本地端口。
- 桌面菜单的更新检查面向本项目的 GitHub Releases；不会下载安装，也不能用它判断某个本地 `1.0.5` 包是否包含同版本的后续改动。

开发环境：Windows x64、Node.js 22.12 或更高版本、npm 和 Git。

```powershell
npm ci
npm run app
```

`npm start` 仅运行本地 Web 后端；内嵌终端、原生剪贴板和窗口材质等功能需要桌面版。

```powershell
npm run dist:win
```

默认安装包为 `dist/fanbox-pro-1.0.5-x64.exe`（NSIS，正常压缩）。`dist/win-unpacked/` 需要整体使用，不能只复制其中的 EXE。只有需要重建原生 `node-pty` 模块时，再准备 Python 和 Visual Studio C++ Build Tools 并运行 `npm run rebuild`。如果 Windows 构建已生成完整 `win-unpacked` 但写入 EXE 资源失败，可运行 `node scripts/finalize-win.js dist/win-unpacked` 后用 `npm run dist:win -- --prepackaged dist/win-unpacked` 重新封装。

常用验证：

```powershell
npm test
node tests/file-pane-resize-ui.js
node tests/sidebar-drawer-ui.js
node tests/ssh-output-flow.js
node tests/cli-wecom-native-roundtrip.js
node tests/wecom-multiselect-roundtrip.js
```

企微自动测试使用模拟 Bot；它不能代替真实企业账号、组织策略和网络条件下的线上联调。

## 文档与项目来源

- [用户指南](doc/README.md) · [网页版指南](doc/index.html) · [完整博客](doc/fanbox-pro-windows.md) · [更新日志](CHANGELOG.md)
- [旧 Windows README](docs/README-legacy-windows.md) · [上游 README 存档](docs/README-original-fanbox.md)
- fanbox-pro 基于 [alchaincyf/fanbox](https://github.com/alchaincyf/fanbox)（花叔 / Huashu）独立维护，是 Windows 衍生版本，不是上游官方 Windows 发行版。主题参考 Terax，编辑器配色包含 UIW 主题的适配。
- 欢迎通过 [Issues](https://github.com/ayxyj/fanbox-pro/issues) 报告问题：请附 Windows 版本、软件版本、构建日期或提交号、复现步骤和脱敏后的日志。
- 项目采用 [MIT 许可证](LICENSE)，保留原作者版权声明；第三方内容遵循其各自许可。
