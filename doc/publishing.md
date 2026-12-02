# 文档阅读、导入与维护

本指南提供 GitBook 可用的 Markdown 目录、`SUMMARY.md` 导航、仓库根目录的 `.gitbook.yaml` 配置及相对路径截图。无需启动 FanBox 即可阅读。

## 本地阅读

打开同目录 `index.html` 查看带侧栏导航的离线阅读版。保留 `assets` 文件夹和 HTML 的相对位置；直接分享时建议发送整个 ZIP 包。

Markdown 编辑器可以直接打开 `README.md`，通过章节链接阅读。截图都保存在 `assets` 中，不依赖外部图床。

## 导入 GitBook

通过 Git Sync 把此目录映射为一个文档空间，连接 `ayxyj/fanbox-pro` 的 `codex/windows-git-sync` 分支。仓库根目录的 `.gitbook.yaml` 把内容根设为 `./doc/`，首页和导航分别使用 `doc/README.md` 和 `doc/SUMMARY.md`。如果旧空间手动设置过 `docs/user-guide`，请同步改为 `doc/`，再检查首页、导航和图片。

如果单独导入 `doc/` 的内容，请保留 `README.md`、`SUMMARY.md` 和 `assets/` 的相对位置。只有线上空间已经配置相应分支的 Git Sync 才会自动导入；推送 Git 不代表已经验证或发布线上站点。

GitBook 的导航和内容配置依据：[官方内容配置文档](https://gitbook.com/docs/docs-as-code/git-sync/content-configuration)。

## 截图来源与更新

首页和博客中的两张布局图来自 Windows 工作分支 1.0.5；其余截图沿用 2026-10-20 的演示素材。截图使用独立用户目录和示例项目。AI 对话中的模型回复为明确标记的演示内容；命令授权图使用真实弹窗组件展示，没有执行该命令。

没有创建真实企微机器人、发送真实消息或连接生产服务器；因此企微手机端和 SFTP 没有伪造的操作截图，相关章节通过步骤和命令示例说明。

维护时更新对应章节及截图，再检查 `SUMMARY.md` 和图片相对链接。源码仓库中的 `scripts/capture-user-guide.js` 可重新生成演示截图；它使用测试端口和独立配置，不应与相同端口的测试同时运行。

本次文字同步至 2026-11-30 的 Windows 工作分支 1.0.5 构建。早期截图用来指示功能位置；与当前版本的细节有出入时以正文为准。

## 重新生成离线版和网站版

在项目根目录执行：

```powershell
node scripts/build-user-guide.js
node scripts/build-user-guide-web.js
```

第一条校验 Markdown 链接和截图路径并更新 `doc/index.html`；第二条生成 `dist/fanbox-pro-guide-web`，其中 `index.html` 与 `assets` 可一起部署。离线页的适用版本和文档日期从本指南首页读取，不再单独维护旧版本标注。这些操作不修改软件版本号，也不发布网站或 Release。
