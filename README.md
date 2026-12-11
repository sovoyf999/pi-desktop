# Pi Desktop（Android）

把 Pi（https://pi.dev，终端编码 agent）做成一个安卓 APK：应用自带 Node、Pi、bash、git、curl、jq
和依赖库，在应用私有目录本地运行，不依赖 Termux / cccodroid / 电脑。

当前版本：**0.9.0**（versionCode 16）。APK 约 222 MB，运行时解压后约 200 MB。

## 架构

```
APK
├─ MainActivity：全屏 WebView + AndroidBridge（JS 桥）+ 系统对话框/文件选择器/相机
├─ PiService：前台服务
│   ├─ RpcSession：node pi --mode rpc，聊天主链路
│   ├─ Session：PTY 里的 Pi TUI，或 bash -l（Shell 模式）
│   └─ AuthSession：PTY 里的 pi auth login
├─ RuntimeInstaller：首次启动把 assets/usr.zip 解到 files/usr（STAMP 变更会重解）
├─ jni/pty.c：forkpty + execve + TIOCSWINSZ + SIGWINCH
├─ permission-extension.js：Pi 扩展，bash/edit/write 前经 RPC 请用户确认
├─ tools/verify-ui.mjs：jsdom UI 门禁
└─ assets/
   ├─ index.html / app.css / app.js / xterm.js / marked.js / purify.js
   └─ usr.zip（约 202 MB，存储时不压缩）
      ├─ bin/node, bash, rg, fd, git, curl, jq, pi
      ├─ libexec/git-core（git 子命令）
      ├─ share/pi/pi-permission.js（工具确认扩展）
      ├─ lib/*.so
      └─ lib/node_modules/@earendil-works/pi-coding-agent
```

运行链路：
- 聊天：WebView ⇄ AndroidBridge ⇄ PiService.RpcSession ⇄ `pi --mode rpc`（JSONL）。
- 终端：xterm.js ⇄ PTY ⇄ `pi` TUI 或 `bash -l`。
- 工具确认：Pi `extension_ui_request` ⇄ WebView 确认卡片 ⇄ `extension_ui_response`。

目录：
- HOME：`/data/user/0/dev.pidesktop/files/home`
- 工作区：`files/home/workspace`（项目是它的子目录）
- Pi 配置：`files/home/.pi/agent`（`auth.json`、`models.json`、`mcp.json`、`extensions/`）
- 会话：`files/home/.pi/chat-sessions`
- 书签：`files/home/pi-bookmarks.jsonl`
- 日志：`files/home/pi-ui.log`、`files/home/pi-rpc.log`

## 功能

- 聊天：流式文字/思考/工具卡片、Markdown、图片附件、通用文件导入（`@path`）
- 会话：新建/切换/重命名/删除/搜索/分享，消息复制与书签
- 登录：Pi OAuth、Anthropic/OpenAI 等 API Key、自定义 OpenAI/Anthropic 兼容接口
- 模型：模型列表、思考强度、上下文用量、花费
- 文件：浏览/预览/编辑/新建文件与文件夹
- 终端：Pi TUI 与 bash Shell 两种模式
- 项目：切换工作区子目录，文件和终端跟随
- 工具确认：bash/edit/write 前弹确认，可在设置关闭
- 扩展：查看 MCP/扩展/技能/常用指令，编辑 mcp.json，在 Shell 里 `pi install`
- 定时任务：应用打开时按本机时间发送提示
- 主题：浅色/深色，状态栏同步；聊天字号可调
- 门禁：`node tools/verify-ui.mjs`（jsdom 启动、各面板、品牌残留、扩展确认）

## 构建

不依赖 Android SDK：编译期用设备自带的 `framework.jar` 转成 classpath。

```sh
# 1. 生成编译 classpath（只需一次；Android 系统更新后重跑）
tools/make-classpath.sh

# 2. 收集运行时并打 usr.zip（约 202 MB，存储不压缩）
python3 -I stage-runtime.py

# 3. 编译、打包、签名
./build.sh

# 4. UI 门禁
node tools/verify-ui.mjs
```

产物：`PiDesktop-0.9.0.apk`，交付副本 `/sdcard/cccodroid/PiDesktop-0.9.0.apk`。

## 已知限制

- 首次启动解压约 200 MB 运行时，通常几十秒到一两分钟；升级改 STAMP 会重解。
- 定时任务只在应用打开时触发；还没接 Android AlarmManager。
- 截屏按钮提示用系统截图后选图片；相机附件是系统相机返回的缩略图。
- 工作区在应用私有目录；`/sdcard` 只用于交付 APK。
- 工具确认不支持“始终允许某个命令”的规则；目前是逐次确认，可在设置整体关闭。