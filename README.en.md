# Pi Desktop

<img src="res/drawable/icon.png" width="96" align="right" alt="Pi Desktop icon">

**An Android client that runs the official [Pi](https://pi.dev) coding agent locally.**

Pi Desktop bundles Node, Pi, bash, git, curl and jq into one APK. The agent reads and writes files,
runs commands and keeps its sessions on the device; nothing is executed on a remote IDE server.
The UI is our own Android/WebView implementation. cccodroid's layout is a design reference — this is
**not** a cccodroid gateway fork and does not ship cccodroid's web app.

[简体中文](README.md)

[![Release](https://img.shields.io/github/v/release/sovoyf999/pi-desktop?label=release)](https://github.com/sovoyf999/pi-desktop/releases/latest)
[![License](https://img.shields.io/github/license/sovoyf999/pi-desktop)](LICENSE)
![Android 8+](https://img.shields.io/badge/Android-8%2B%20arm64-3ddc84)
![Pi 1.9.1](https://img.shields.io/badge/Pi-1.9.1-111111)

## Download

Get the latest APK from [Releases](https://github.com/sovoyf999/pi-desktop/releases/latest).

- Package: `dev.pidesktop`
- Version: `1.1.1` (versionCode 19)
- minSdk 26, targetSdk 28, arm64-v8a
- Debug-signed sideload build; not on Google Play
- APK ≈ 222 MB. On first launch it extracts ≈ 200 MB of runtime into app-private storage and shows progress.

Voice input uses the system speech service and needs microphone permission. After installing, open **Settings → Providers** and add an API key or a custom OpenAI/Anthropic-compatible
endpoint, or use Pi's account login from the login sheet.

## Features

| Area | What you get |
| --- | --- |
| Chat | Streaming text, thinking blocks, tool cards, Markdown, image attachments, generic file import (`@path`), system voice input |
| Sessions | New / switch / rename / delete / search / share; cross-session full-text search; history survives restarts |
| Login | Pi OAuth, Anthropic/OpenAI API keys, custom OpenAI / Anthropic-compatible endpoints |
| Models | Model list, thinking level, context usage, cost |
| Tool safety | Master switch plus per-tool confirmation for bash/edit/write; one-tap “allow all” / “confirm all” |
| Files | Browse, preview, edit, create files and folders in the workspace |
| Terminal | Pi TUI and a real bash shell, switchable, both in a PTY |
| Projects | Switch between subfolders of the workspace; files and terminal follow |
| Extras | MCP/extensions/skills/prompts listing, one-tap built-in skills, `mcp.json` editor, Android scheduled prompts, Library (recent files), lineage timeline, bookmarks that jump back to messages, usage page |
| Settings | MiuiX-style full page: model/thinking, capability switches (bash/read/edit/write/skills/MCP/extensions), permissions, APPEND_SYSTEM.md / AGENTS.md, accent color, chat font, compact mode |

## Architecture

```
APK
├─ MainActivity       full-screen WebView + AndroidBridge (files, dialogs, camera, share)
├─ PiService          foreground service
│  ├─ RpcSession      node pi --mode rpc (JSONL chat protocol)
│  ├─ Session         PTY running Pi TUI or bash -l
│  └─ AuthSession     PTY running pi auth login
├─ RuntimeInstaller   extracts assets/usr.zip into files/usr (STAMP-gated)
├─ jni/pty.c          forkpty + execve + TIOCSWINSZ + SIGWINCH
├─ permission-extension.js
│                     Pi extension: tool_call → extension_ui_request → app dialog
├─ tools/verify-ui.mjs, tools/verify-permission.mjs
│                     reproducible UI / extension gates
└─ assets/
   ├─ index.html, app.css, app.js, xterm.js, marked.js, purify.js
   └─ usr.zip (not committed; ≈ 202 MB, stored uncompressed)
      ├─ bin/node, bash, rg, fd, git, curl, jq, pi
      ├─ libexec/git-core
      ├─ share/pi/pi-permission.js
      ├─ lib/*.so
      └─ lib/node_modules/@earendil-works/pi-coding-agent
```

Chat path: WebView ⇄ AndroidBridge ⇄ `PiService.RpcSession` ⇄ `pi --mode rpc` (JSONL).
Terminal path: xterm.js ⇄ PTY ⇄ Pi TUI or bash.
Tool confirmation: Pi `tool_call` ⇄ extension `ctx.ui.confirm` ⇄ `extension_ui_request` ⇄ app sheet ⇄
`extension_ui_response`.

App-private paths:

- HOME: `files/home`
- Workspace: `files/home/workspace`
- Pi config: `files/home/.pi/agent` (`auth.json`, `models.json`, `mcp.json`, `extensions/`)
- Sessions: `files/home/.pi/chat-sessions`
- Bookmarks: `files/home/pi-bookmarks.jsonl`
- Logs: `files/home/pi-ui.log`, `files/home/pi-rpc.log`

## Build

The checked-in build is the one used on-device inside **cccodroid's Termux prefix**. It deliberately
avoids Gradle and the Android SDK: `aapt2`, `d8`, `apksigner`, `clang` and a `framework.jar`-derived
classpath are taken from the device.

Prerequisites:

- Android 8+ arm64 device with the cccodroid toolchain (`PREFIX`, default
  `/data/user/0/cc.codroid/files/usr`)
- `node`, `bash`, `git`, `curl`, `jq` in `$PREFIX/bin`
- Pi installed under `$PREFIX/lib/node_modules/@earendil-works/pi-coding-agent`
- JDK 21, Python 3.8+, `zip`/`unzip`
- `tools/make-classpath.sh` output at `$TMPDIR/pidesk-build/framework-api52.jar`

```sh
# 1. Generate a compile classpath from the device framework (once per system update)
tools/make-classpath.sh

# 2. Collect the runtime and build assets/usr.zip (≈ 202 MB, stored uncompressed)
python3 -I stage-runtime.py

# 3. Compile, package and sign
./build.sh
# → PiDesktop-1.1.1.apk
```

A standard Android SDK/Gradle build is not included yet; the source layout is plain Java + native JNI
and can be ported.

## Verify

```sh
npm install          # jsdom for the UI gate
npm run verify
```

`tools/verify-ui.mjs` boots the real `assets/index.html` in jsdom with a stubbed bridge and checks
the title, brand regressions, settings/plus/scheduler/lineage/usage/bookmarks/extensions panels and
the tool-confirmation sheet. `tools/verify-permission.mjs` runs a mock OpenAI endpoint through Pi RPC
and asserts that an allowed `bash` tool executes and a denied one is blocked.

## Privacy and security

- Files, sessions, API keys and logs stay in the app's private storage.
- No analytics or telemetry is built in. Network access is used only for the provider endpoint you
  configure, and for explicit package installs you run.
- The tool-confirmation extension is enabled by default for `bash` / `edit` / `write`; it can be
  turned off in Settings. It does not implement per-command "always allow" rules yet.
- The APK is debug-signed for sideloading. Do not treat it as a Play Store release build.

## Limitations

- First launch extracts ≈ 200 MB; runtime updates with a new `STAMP` re-extract.
- Scheduled prompts use Android AlarmManager daily and are restored after reboot; battery optimizations may delay them by a few minutes.
- The screenshot tile explains how to attach a system screenshot; the camera tile uses the camera
  app's returned thumbnail.
- Workspace is app-private; `/sdcard` is only used to deliver the APK in the development setup.
- Only arm64-v8a is packaged.

## Third-party

Pi is MIT-licensed. The runtime also contains Node.js, bash, git (GPLv2), curl (MIT), jq (MIT),
ripgrep, fd and their dependencies. The UI includes xterm.js (MIT), marked (MIT), DOMPurify
(Apache-2.0 / MPL-2.0) and OFL fonts. See [THIRD-PARTY.md](THIRD-PARTY.md) and the license files
under `assets/licenses/` and `assets/fonts/`.

## License

Original code in this repository is released under the [MIT License](LICENSE). Bundled third-party
components keep their own licenses.