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
npm ci --no-audit --no-fund --ignore-scripts
node --check assets/app.js
node --check permission-extension.js
node tools/verify-ui.mjs
node tools/verify-permission-unit.mjs
python3 -m py_compile stage-runtime.py tools/fixver.py
bash -n build.sh tools/verify.sh tools/make-classpath.sh
node tools/verify-governance.mjs
```

> **门禁范围声明**：以上检查是**静态语法 + UI/权限行为回归**，云端 CI **不编译 Java、不打 APK、不做端到端权限测试**（`build.sh` 依赖设备侧 aapt2/d8 与从 `framework.jar` 转出的 api jar）。因此 CI 全绿 ≠ 应用可安装运行；涉及 `java/**` 的改动必须在本地跑一次 `bash build.sh` 并在 PR 描述里贴出结果。

如果本地已准备好 `build/runtime`，额外执行完整端到端权限测试：

```bash
npm run verify
```

## 3. 工作流与 OpenSSF 供应链纪律

1. **禁止直接向 `main` 推送大改动**：所有功能、修复和架构升级（如 `1.0beta` Gradle / Compose / 并行会话改造）均应通过特性分支 + Pull Request 合入，确保 GitHub Actions CI、CodeQL 与 Scorecard 全绿。

   本节只是文字约定，**必须在仓库设置里落地才真正生效**。`Settings → Branches → Add branch protection rule`（或 `Rulesets`）需要同时开启：
   - `Restrict direct pushes` → 禁止 force push、禁止删除 `main`；
   - `Require a pull request before merging` → `Require review before merging` = 1，并勾选 `.github/CODEOWNERS`；
   - `Require status checks to succeed` → 加入 **`Harness & Static Gates`**、**`Analyze (javascript-typescript)`**、**`Analyze (python)`**、**`Analyze (actions)`**；
   - `Block merges by new contributors`（本仓已接受过外部 bot fork 的 PR，建议开启）。

   注意：`tools/verify-*.mjs` 与被测代码在同一棵树里，**任何 PR 都能改掉门禁本身**；没有 required checks + review 时，AGENTS.md 的红线只是装饰。
2. **源码与 Release 二进制严格一致**：发布任何 GitHub Release APK 前，必须先将对应版本源码（含 `versionCode` / `versionName` 与构建脚本）合入仓库，并在 Release 说明中附带每个 APK 的 **SHA-256 校验值**。
3. **禁止向 Git 提交构建产物与敏感文件**：严禁提交 `.apk`、`.so`、`.dex`、`.jar`、`.keystore`、`.jks`、`usr.zip` 或任何 API Key / Token。
4. **第三方依赖可追踪**：
   - `package.json` 变动必须同步更新 `package-lock.json`。
   - `assets/` 下的 vendored 库（`marked.js`、`purify.js`、`xterm.js`）以及打包进运行时的组件（Node、bash、git、curl、jq、ripgrep、fd、Python、ffmpeg 等）必须在 `THIRD-PARTY.md` 中如实登记版本与许可证。
5. **Android 安全基线演进**：
   - 逐步提高 `targetSdkVersion`，避免停留在过旧的 API 28。
   - 移除全局 `android:usesCleartextTraffic="true"`；如仅需本地回环调试，改用 `network_security_config.xml` 仅放行 `127.0.0.1` / `localhost`。

## 4. 已确认的运行时风险（用户可见，修复前必须在 README/SECURITY 标注）

以下四条已逐条对着 `main` 源码核实，**不是猜测**：

1. **关掉「扩展」开关 = 关掉工具确认门禁**。`PiService.java` 的 TUI 与 RPC 两条路径都是
   `if (approveExt.isFile() && pref("extensions", true)) cmd.add("--extension", ...)`，同时 `addPiFlags()` 还会追加 `--no-extensions`。
   设置页里那个第三方扩展开关顺带卸载了安全门禁，且没有任何 UI 提示。
   → 修复方向：`pi-permission.js` 无条件挂载；挂载失败或文件缺失时必须向 UI 报“确认门禁不可用”，禁止静默降级。
2. **定时任务以 `PI_APPROVE_TOOLS=0` 运行**：`buildEnv()` 中为
   `"PI_APPROVE_TOOLS=" + (!backgroundRun && pref("approve_tools", true) ? "1" : "0")`。
   `backgroundRun` 是 service 级共享标志，后台任务在飞期间用户手开的同一个会话也不弹确认，直到 `agent_settled` / 进程退出才复位。
   → 修复方向：定时任务用独立进程 + 显式的“计划任务工具白名单”策略，不复用全局 `backgroundRun`。
3. **`permission-extension.js` 在 `event.toolName` 缺失时直接 `return`（fail-open）**。
   `tools/verify-permission-unit.mjs` 第 9 条只是锁住当前行为防漂移，不是认可它。
4. **`pi-permission.js` 的 ESM 加载依赖 Node 的模块语法探测**：仓库无 `"type": "module"` 时（现已补上），运行时那份副本同样靠探测加载；一旦加载失败，`isFile()` 仍为真但扩展不生效，确认门禁静默消失。
   → `tools/verify-governance.mjs` 现在会断言 `package.json` 显式声明 `"type": "module"`，并校验 Java 挂载路径与 `stage-runtime.py` 产出路径一致。
5. `RuntimeInstaller.install` 的 Zip Slip 防护是 **`name.contains("..")` 黑名单**（不是完全无校验，也不是 `getCanonicalPath()` 前缀校验）；`workDir()` 里已有正确的 canonical 前缀校验范式，照抄即可。`assets/usr.zip` 解压无 hash 校验（来源是 APK 自身 assets，风险中低）。

## 5. 其他已知技术债（优先在后续 PR 中清零）

- [ ] 将 `1.0beta`（Gradle + Compose + 并行会话 + 权限分级）的完整源码同步至仓库，并补齐 `v1.0beta` Release 的 APK SHA-256。
- [ ] 修复 `PiService.java` 中关闭 `extensions` 开关会顺带卸载 `pi-permission.js` 的逻辑耦合。
- [ ] 收紧 `PiService.java` 后台定时任务（`backgroundRun`）权限策略，避免静默设置 `PI_APPROVE_TOOLS=0` 全放行。
- [ ] 为 `MainActivity.renameSession` 和 `RuntimeInstaller.install` 补齐 `getCanonicalPath()` 边界校验（`RuntimeInstaller` 现状见上一节第 5 条）。
- [ ] **源码与已发布 APK 对应关系**：`main` 当前是 `versionCode 19 / versionName 1.1.1`，而 Releases 上的 `v1.0beta` 是 `versionCode 68` —— 用户下载的二进制无法从仓库复现。需要一条 release 工作流：构建 APK → 产出 SHA-256 → 附对应 tag 与 provenance，并在门禁里校验 `AndroidManifest.xml` 的 versionCode 相对上一个 release 单调递增。
- [ ] 在 `THIRD-PARTY.md` 补全 `1.0beta` 运行时新增的 Python、ffmpeg 等组件清单，并在 Gradle 源码入仓后于 `.github/workflows/codeql.yml` 启用 `java-kotlin` 扫描。
