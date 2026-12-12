# Pi Desktop

<img src="res/drawable/icon.png" width="96" align="right" alt="Pi Desktop 图标">

**在安卓上本地运行官方 [Pi](https://pi.dev) 编码 agent 的客户端。**

APK 自带 Node、Pi、bash、git、curl、jq、Python 与 ffmpeg，agent 在应用私有目录里读写文件、执行命令，
不依赖远程 IDE 服务器。界面是自研的 Android/WebView + 原生 Compose 混合实现，底栏与外观面板使用官方
液态玻璃材质库。

[English](README.en.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/pi-desktop?label=release)](https://github.com/sovoyf999/pi-desktop/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/pi-desktop)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi 1.9.1](https://img.shields.io/badge/Pi-1.9.1-111111)

## 下载

从 [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest) 下载最新 APK。

- 包名：`dev.pidesktop`
- 版本：`1.0beta`（versionCode 68）
- minSdk 26，targetSdk 28，arm64-v8a
- 调试签名、侧载版本，没有上架 Google Play
- APK 约 142 MB；首次启动会在应用私有目录展开约 330 MB 运行时，界面会显示进度。语音输入需要系统语音服务和录音权限。

安装后打开 **设置 → 接口与 API Key** 填密钥或自定义兼容接口，也可以在登录面板里用 Pi 的账户登录。

## 功能

| 模块 | 内容 |
| --- | --- |
| 聊天 | 流式文字、思考块、工具卡片、Markdown、代码块/表格复制、重新生成、追加意见、图片附件、系统语音输入 |
| 并行会话 | 同时运行 1–4 个独立任务，顶栏槽位切换，切走不打断正在跑的一轮，设置里可调上限 |
| 上下文 | 实时占用进度条，可拖动压缩阈值（50–100%），越线自动压缩 |
| 会话 | 新建 / 切换 / 重命名 / 删除 / 搜索 / 分享；跨会话全文搜索；重启应用后历史还在 |
| 模型 | 模型列表、思考强度（默认/低/高/最大/关闭，强制生效）、上下文占用、花费 |
| 接口 | 内置提供商登录、密钥保存、自定义接口（地址、协议、密钥、多个模型 ID、上下文窗口） |
| 工具安全 | 权限等级（全部拒绝 / 安全放行 / 全部放行 / 自动）+ 工具确认总开关与逐项开关 |
| 外观 | 液态玻璃底栏与参数面板、浅色/深色自动跟随、强调色色相轮盘 + HEX + 不透明度、MiSans、界面缩放、紧凑模式 |
| 文件 | 浏览、预览、编辑、新建文件/文件夹 |
| 终端 | Pi TUI 和真正的 bash，两种模式可切换，都跑在 PTY 里 |
| 项目 | 切换工作区子目录，文件和终端跟着走 |
| 产出 | 自动收集本轮写/改过的文件，抽屉「产出」里一键预览 |
| 多 Agent | 同一句话同时派给多个空闲会话，配合并行槽对比结果 |
| 其他 | 扩展/技能列表、内置技能安装、配置文件编辑、Android 定时任务、最近文件、时间线、书签跳回消息、用量页 |

## 架构

```
APK
├─ MainActivity       全屏 edge-to-edge WebView + AndroidBridge
├─ NativeDock         Compose 液态玻璃底栏（官方材质库）
├─ PiService          前台服务
│  └─ RpcSession ×1–4 每个并行槽一个 Pi RPC 进程（JSONL）
├─ RuntimeInstaller   assets/usr.zip → files/usr（STAMP 控制重解）
├─ jni/pty.c          forkpty + execve + TIOCSWINSZ + SIGWINCH
└─ assets/            index.html、app.css、app.js、xterm.js、marked、purify、usr.zip
```

聊天链路：WebView ⇄ AndroidBridge ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc`（JSONL）。
工具确认：Pi `tool_call` ⇄ 扩展 `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄ 应用确认卡片。

应用私有路径：

- HOME：`files/home`
- 工作区：`files/home/workspace`
- Pi 配置：`files/home/.pi/agent`
- 会话：`files/home/.pi/chat-sessions`（并行槽在 `parallel-N` 子目录）

## 构建

需要 JDK 21、Android SDK 37，以及设备端可执行的 `aapt2`（构建脚本通过 `android.aapt2FromMavenOverride`
指定）。运行时包由 `assets/usr.zip` 提供，构建前先生成/更新它。

```sh
./gradlew :pi-app:assembleRelease
# → pi-app/build/outputs/apk/release/pi-app-release.apk
```

## 隐私与安全

- 文件、会话、密钥、日志都在应用私有存储里。
- 没有内置统计或遥测；联网只用于你配置的模型接口，以及你主动执行的包安装。
- APK 是调试签名的侧载包，不要当作应用商店发布版。

## 限制

- 首次启动展开约 330 MB；`STAMP` 变化后会重新展开。
- 并行槽每个都是一个进程，开 4 个会明显吃内存。
- 定时任务用系统闹钟每日触发，系统省电策略可能把它推迟几分钟。
- 只打包了 arm64-v8a。

## 第三方

Pi 是 MIT 许可。运行时还包含 Node.js、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 及它们的依赖。
界面包含 xterm.js（MIT）、marked（MIT）、DOMPurify（Apache-2.0 / MPL-2.0）和 OFL 字体。
详见 [THIRD-PARTY.md](THIRD-PARTY.md)。

## 许可证

本仓库的原创代码使用 [MIT License](LICENSE)。打包的第三方组件保留各自许可证。