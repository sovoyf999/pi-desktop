# Security Policy / 安全策略

## Supported Versions / 支持版本

| Version | Supported |
| --- | --- |
| Latest release (`main`) | Yes |
| Older builds | No |

## Reporting a Vulnerability / 报告安全漏洞

请不要在公开 Issue 中直接披露未修复的高危漏洞（如命令注入、路径穿越、WebView XSS、权限绕过或凭据泄露）。

Please do **not** open a public GitHub issue for undisclosed security vulnerabilities (such as command injection, path traversal, WebView XSS, tool-approval bypass, or credential exposure).

- **首选方式 / Preferred**：通过仓库的 **GitHub Security Advisories**（`Security -> Advisories -> Report a vulnerability`）私密提交。
- **回复预期 / Response**：维护者将在收到报告后尽快确认影响范围、评估修复方案并在新版本发布后公开致谢与说明。

## Security Model & Boundaries / 安全模型与边界

Pi Desktop 在 Android 应用私有沙盒目录内运行本地 Node / Pi 编码代理，核心信任边界包括：

1. **工具执行门禁（`permission-extension.js` + `PiService`）**：在调用 `bash` / `edit` / `write` 等具副作用工具前拦截并弹起确认卡片；安全拦截扩展不应被普通扩展开关意外卸载，后台定时任务也不应静默放行高危命令。
2. **WebView 与 `AndroidBridge`（`MainActivity.java` + `assets/app.js`）**：Markdown 输出必须经 `DOMPurify` 清洗；所有涉及文件与会话路径的桥接方法必须通过 `getCanonicalPath()` 校验目录边界。
3. **运行时解包（`RuntimeInstaller.java`）**：解压 `assets/usr.zip` 必须防范 Zip Slip 路径穿越，并建议配合完整性校验。
4. **发布透明度**：每个 Release 的二进制 APK 应与仓库对应提交/标签源码保持一致，并在 Release 说明中附带 SHA-256 校验值。
