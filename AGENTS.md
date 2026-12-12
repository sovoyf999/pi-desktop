# AGENTS.md — Pi Desktop 工程护栏与 AI 协作契约

本文件面向在 `sovoyf999/pi-desktop` 仓库中工作的 **AI 编码代理与人类贡献者**，按 **Harness Engineering（硬门槛）+ OpenSSF 最佳实践（软指标）** 定义不可绕过的工程红线。

## 1. 仓库架构与高危信任边界

| 路径 | 职责 | 安全红线（修改时必须重点审计） |
| --- | --- | --- |
| `permission-extension.js` | Pi `tool_call` 权限确认拦截扩展 | 禁止弱化默认确认行为；必须保留超时拒绝语义，并配套更新 `tools/verify-permission-unit.mjs` |
| `java/dev/pidesktop/PiService.java` | 前台服务、Pi RPC / PTY 进程拉起、环境变量注入 | 安全拦截扩展必须**独立于用户第三方 `extensions` 开关**强制挂载；后台定时任务不得静默关闭全部工具确认 |
| `java/dev/pidesktop/MainActivity.java` | WebView、`AndroidBridge`、文件/会话/密钥桥接 | 所有文件与会话路径操作（含 `renameSession`）必须用 `getCanonicalPath()` 校验目录前缀；不得泄露密钥到日志 |
| `java/dev/pidesktop/RuntimeInstaller.java` | 首次启动解压 `assets/usr.zip` | 解压每个 ZipEntry 前必须做 `getCanonicalPath()` 前缀校验以防 Zip Slip |
| `jni/pty.c`, `jni/ptyhost.c` | `forkpty` / `execve` / `SIGWINCH` 原生层 | `forkpty` 子进程中仅调用 async-signal-safe 函数；任何改动必须通过 `gcc -fsyntax-only -Wall -Wextra` |
| `assets/app.js`, `assets/index.html` | WebView 聊天与终端前端 | 渲染模型输出必须经过 `DOMPurify.sanitize(...)`；禁止引入 `eval` / 未转义 `innerHTML` 拼接不可信文本 |
| `.github/workflows/*` | CI、CodeQL、OpenSSF Scorecard 门禁 | 顶层必须显式声明最小 `permissions`；所有第三方 Action 必须锁定 **40 位完整 Commit SHA** 并加 `persist-credentials: false` |

## 2. 每次提交前的强制验证命令（Deterministic Gates）

修改代码后，提交 PR 前必须全部跑通以下确定性检查，禁止跳步或仅凭肉眼放行：

```bash
node --check assets/app.js
node --check permission-extension.js
node tools/verify-ui.mjs
node tools/verify-permission-unit.mjs
python3 -m py_compile stage-runtime.py tools/fixver.py
bash -n build.sh tools/verify.sh tools/make-classpath.sh
node tools/verify-governance.mjs
```

如果本地已准备好 `build/runtime`，额外执行完整端到端权限测试：

```bash
npm run verify
```

## 3. 工作流与 OpenSSF 供应链纪律

1. **禁止直接向 `main` 推送大改动**：所有功能、修复和架构升级（如 `1.0beta` Gradle / Compose / 并行会话改造）均应通过特性分支 + Pull Request 合入，确保 GitHub Actions CI、CodeQL 与 Scorecard 全绿。
2. **源码与 Release 二进制严格一致**：发布任何 GitHub Release APK 前，必须先将对应版本源码（含 `versionCode` / `versionName` 与构建脚本）合入仓库，并在 Release 说明中附带每个 APK 的 **SHA-256 校验值**。
3. **禁止向 Git 提交构建产物与敏感文件**：严禁提交 `.apk`、`.so`、`.dex`、`.jar`、`.keystore`、`.jks`、`usr.zip` 或任何 API Key / Token。
4. **第三方依赖可追踪**：
   - `package.json` 变动必须同步更新 `package-lock.json`。
   - `assets/` 下的 vendored 库（`marked.js`、`purify.js`、`xterm.js`）以及打包进运行时的组件（Node、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 等）必须在 `THIRD-PARTY.md` 中如实登记版本与许可证。
5. **Android 安全基线演进**：
   - 逐步提高 `targetSdkVersion`，避免停留在过旧的 API 28。
   - 移除全局 `android:usesCleartextTraffic="true"`；如仅需本地回环调试，改用 `network_security_config.xml` 仅放行 `127.0.0.1` / `localhost`。

## 4. 当前已知安全技术债（优先在后续 PR 中清零）

- [ ] 将 `1.0beta`（Gradle + Compose + 并行会话 + 权限分级）的完整源码同步至仓库，并补齐 `v1.0beta` Release 的 APK SHA-256。
- [ ] 修复 `PiService.java` 中关闭 `extensions` 开关会顺带卸载 `pi-permission.js` 的逻辑耦合。
- [ ] 收紧 `PiService.java` 后台定时任务（`backgroundRun`）权限策略，避免静默设置 `PI_APPROVE_TOOLS=0` 全放行。
- [ ] 为 `MainActivity.renameSession` 和 `RuntimeInstaller.install` 补齐 `getCanonicalPath()` 边界校验。
- [ ] 在 `THIRD-PARTY.md` 补全 `1.0beta` 运行时新增的 Python、ffmpeg 等组件清单，并在 Gradle 源码入仓后于 `.github/workflows/codeql.yml` 启用 `java-kotlin` 扫描。
