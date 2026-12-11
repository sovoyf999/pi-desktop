# Pi Desktop

<img src="res/drawable/icon.png" width="96" align="right" alt="Pi Desktop 图标">

**在安卓上本地运行官方 [Pi](https://pi.dev) 编码 agent 的客户端。**

APK 里自带 Node、Pi、bash、git、curl、jq，agent 在应用私有目录里读写文件、执行命令，不依赖远程 IDE
服务器。界面是我们自己的 Android/WebView 实现；cccodroid 的布局只作为设计参考——这不是 cccodroid
网关的分支，也不包含 cccodroid 的 Web 应用。

[English](README.en.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/pi-desktop?label=release)](https://github.com/sovoyf999/pi-desktop/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/pi-desktop)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi 1.9.1](https://img.shields.io/badge/Pi-1.9.1-111111)

## 下载

从 [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest) 下载最新 APK。

- 包名：`dev.pidesktop`
- 版本：`1.1.1`（versionCode 19）
- minSdk 26，targetSdk 28，arm64-v8a
- 调试签名、侧载版本，没有上架 Google Play
- APK 约 222 MB；首次启动会在应用私有目录展开约 200 MB 运行时，界面会显示进度。语音输入需要系统语音服务和录音权限。

安装后打开 **设置 → 接口与型号** 填 API Key 或自定义 OpenAI / Anthropic 兼容接口，也可以在登录面板里用
Pi 的账户登录。

## 功能

| 模块 | 内容 |
| --- | --- |
| 聊天 | 流式文字、思考块、工具卡片、Markdown、图片附件、通用文件导入（`@路径`）、系统语音输入 |
| 会话 | 新建 / 切换 / 重命名 / 删除 / 搜索 / 分享；跨会话全文搜索；重启应用后历史还在 |
| 登录 | Pi OAuth、Anthropic/OpenAI API Key、自定义 OpenAI / Anthropic 兼容接口 |
| 模型 | 模型列表、思考强度、上下文占用、花费 |
| 工具安全 | 工具确认总开关 + bash/edit/write 逐项开关；可一键「全部放行」或「全部确认」 |
| 文件 | 浏览、预览、编辑、新建文件/文件夹 |
| 终端 | Pi TUI 和真正的 bash，两种模式可切换，都跑在 PTY 里 |
| 项目 | 切换工作区子目录，文件和终端跟着走 |
| 其他 | MCP/扩展/技能/常用指令列表、内置技能一键安装、`mcp.json` 编辑、Android 定时任务、库（最近文件）、脉络时间线、书签跳回消息、用量页 |
| 设置 | MiuiX 风格整页设置：模型/思考强度、能力开关（bash/read/edit/write/skills/MCP/扩展）、权限、追加提示词/AGENTS.md、主题强调色、聊天字号、紧凑模式 |

## 架构

```
APK
├─ MainActivity       全屏 WebView + AndroidBridge（文件、对话框、相机、分享）
├─ PiService          前台服务
│  ├─ RpcSession      node pi --mode rpc（JSONL 聊天协议）
│  ├─ Session         PTY 里的 Pi TUI 或 bash -l
│  └─ AuthSession     PTY 里的 pi auth login
├─ RuntimeInstaller   把 assets/usr.zip 解到 files/usr（STAMP 控制重解）
├─ jni/pty.c          forkpty + execve + TIOCSWINSZ + SIGWINCH
├─ permission-extension.js
│                     Pi 扩展：tool_call → extension_ui_request → 应用确认卡片
├─ tools/verify-ui.mjs、tools/verify-permission.mjs
│                     可重复的 UI / 扩展门禁
└─ assets/
   ├─ index.html、app.css、app.js、xterm.js、marked.js、purify.js
   └─ usr.zip（不提交；约 202 MB，存储不压缩）
      ├─ bin/node、bash、rg、fd、git、curl、jq、pi
      ├─ libexec/git-core
      ├─ share/pi/pi-permission.js
      ├─ lib/*.so
      └─ lib/node_modules/@earendil-works/pi-coding-agent
```

聊天链路：WebView ⇄ AndroidBridge ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc`（JSONL）。
终端链路：xterm.js ⇄ PTY ⇄ Pi TUI 或 bash。
工具确认：Pi `tool_call` ⇄ 扩展 `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄ 应用确认卡片 ⇄
`extension_ui_response`。

应用私有路径：

- HOME：`files/home`
- 工作区：`files/home/workspace`
- Pi 配置：`files/home/.pi/agent`（`auth.json`、`models.json`、`mcp.json`、`extensions/`）
- 会话：`files/home/.pi/chat-sessions`
- 书签：`files/home/pi-bookmarks.jsonl`
- 日志：`files/home/pi-ui.log`、`files/home/pi-rpc.log`

## 构建

仓库里的构建脚本是 **cccodroid Termux 前缀** 上用的版本，故意不依赖 Gradle 和 Android SDK：
`aapt2`、`d8`、`apksigner`、`clang` 和由 `framework.jar` 生成的 classpath 都从设备上取。

前置条件：

- Android 8+ arm64 设备，装有 cccodroid 工具链（`PREFIX`，默认
  `/data/user/0/cc.codroid/files/usr`）
- `$PREFIX/bin` 里有 `node`、`bash`、`git`、`curl`、`jq`
- Pi 已安装在 `$PREFIX/lib/node_modules/@earendil-works/pi-coding-agent`
- JDK 21、Python 3.8+、`zip`/`unzip`
- `tools/make-classpath.sh` 的输出在 `$TMPDIR/pidesk-build/framework-api52.jar`

```sh
# 1. 从设备 framework 生成编译 classpath（系统更新后重跑）
tools/make-classpath.sh

# 2. 收集运行时并打 assets/usr.zip（约 202 MB，存储不压缩）
python3 -I stage-runtime.py

# 3. 编译、打包、签名
./build.sh
# → PiDesktop-1.1.1.apk
```

目前还没有标准的 Gradle / Android SDK 构建；源码是普通 Java + JNI，可以自行移植。

## 验证

```sh
npm install          # UI 门禁需要 jsdom
npm run verify
```

`tools/verify-ui.mjs` 用 jsdom 启动真实的 `assets/index.html`，检查标题、品牌残留、设置/＋面板/定时任务/
脉络/用量/书签/扩展面板和工具确认卡片；`tools/verify-permission.mjs` 用 mock OpenAI 接口跑 Pi RPC，
断言允许的 `bash` 会执行、拒绝的会被拦下。

## 隐私与安全

- 文件、会话、API Key、日志都在应用私有存储里。
- 没有内置统计或遥测；联网只用于你配置的模型接口，以及你主动执行的包安装。
- 工具确认扩展默认对 `bash` / `edit` / `write` 开启，可在设置里关闭；目前没有“始终允许某条命令”的规则。
- APK 是调试签名的侧载包，不要当作应用商店发布版。

## 限制

- 首次启动展开约 200 MB；`STAMP` 变化后会重新展开。
- 定时任务用 Android AlarmManager 每日触发，重启手机后会自动恢复；系统省电策略可能把它推迟几分钟。
- 截屏按钮提示用系统截图后选图片；相机附件是系统相机返回的缩略图。
- 工作区在应用私有目录；`/sdcard` 只在开发时用来放 APK。
- 只打包了 arm64-v8a。

## 第三方

Pi 是 MIT 许可。运行时还包含 Node.js、bash、git（GPLv2）、curl（MIT）、jq（MIT）、ripgrep、fd
及它们的依赖。界面包含 xterm.js（MIT）、marked（MIT）、DOMPurify（Apache-2.0 / MPL-2.0）和 OFL
字体。详见 [THIRD-PARTY.md](THIRD-PARTY.md)，以及 `assets/licenses/`、`assets/fonts/` 下的许可证文件。

## 许可证

本仓库的原创代码使用 [MIT License](LICENSE)。打包的第三方组件保留各自许可证。