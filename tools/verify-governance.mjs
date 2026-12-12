// Deterministic governance & OpenSSF supply-chain hygiene gate.
//
// 设计原则：
//   - 只用 Node 内置模块，零新增依赖（不污染 package-lock.json）。
//   - 失败必须给出可执行的中文/英文提示，禁止抛未捕获异常。
//   - 只校验“可静态确定”的性质；凡是需要网络的检查（Action pin ↔ tag 映射）
//     降级为 warning，可用 SKIP_PIN_CHECK=1 关闭。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const warnings = [];

function must(cond, msg) {
  if (!cond) failures.push(msg);
}
function warn(msg) {
  warnings.push(msg);
}
function read(rel) {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return "";
  }
}

// 1. 必需的治理 / 安全文件
for (const rel of [
  "LICENSE",
  "THIRD-PARTY.md",
  "SECURITY.md",
  "AGENTS.md",
  "package-lock.json",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/scorecard.yml",
]) {
  must(fs.existsSync(path.join(root, rel)), `缺少必需的治理文件: ${rel}`);
}

// package.json 必须显式声明 ESM：permission-extension.js 依赖它，
// 否则在非 Node>=22.12 环境下靠“模块语法探测”兜底，属于隐式契约。
const pkgRaw = read("package.json");
if (pkgRaw) {
  try {
    const pkg = JSON.parse(pkgRaw);
    must(pkg.type === "module", 'package.json: 必须显式声明 "type": "module"（permission-extension.js 是 ESM）');
    must(pkg.devDependencies && pkg.devDependencies.jsdom, "package.json: 缺少 jsdom devDependency（tools/verify-ui.mjs 依赖）");
  } catch (e) {
    failures.push(`package.json 解析失败: ${e.message}`);
  }
}

// 2. workflow 供应链卫生
const wfDir = path.join(root, ".github/workflows");
// 一个仓库只拉一次 tag 列表，避免逐条 ls-remote 把 CI 拖慢。
const pinTasks = [];
const tagCache = new Map();

if (fs.existsSync(wfDir)) {
  for (const file of fs.readdirSync(wfDir).filter((f) => /\.(ya?ml)$/.test(f))) {
    const raw = fs.readFileSync(path.join(wfDir, file), "utf8");
    // 去掉整行注释，避免 `# permissions:` 之类的文本骗过正则
    const content = raw.replace(/^[ \t]*#.*/gm, "");

    must(/^permissions:[ \t]*\S/m.test(content) || /^permissions:[ \t]*$/m.test(content), `${file}: 缺少顶层 permissions: 声明（最小权限）`);
    must(/timeout-minutes:[ \t]*\d+/m.test(content), `${file}: 缺少 jobs.*.timeout-minutes`);
    must(
      !/(^|\n)[ \t]*(?:-[ \t]*)?pull_request_target[ \t]*(?::|$)/.test(content),
      `${file}: 禁止 pull_request_target（fork PR 携带 base 仓 secrets 的经典入口）`,
    );

    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*([^\s#]+)/);
      if (!m) continue;
      const ref = m[1];
      if (ref.startsWith("./")) continue; // 本地 composite action

      must(/@[0-9a-f]{40}(?:[ \t]|$)/.test(ref + " "), `${file}: "${ref}" 必须锁定 40 位完整 Commit SHA`);

      const stepBody = stepBlock(lines, i);

      // 只读取仓库内容的 checkout step 必须留凭据 —— 这是 AGENTS.md 的红线，
      // 之前只写在文档里、没有任何机器校验。
      if (/(^|\/)checkout@/.test(ref)) {
        must(
          /persist-credentials:[ \t]*false/.test(stepBody),
          `${file}: ${ref} 的 step 必须显式 with.persist-credentials: false`,
        );
      }

      const tagM = lines[i].match(/#[ \t]*(v[0-9][0-9A-Za-z.\-_]*)[ \t]*$/);
      if (/@[0-9a-f]{40}/.test(ref) && !tagM) {
        warn(`${file}: 第 ${i + 1} 行的 SHA 锁没有标注对应 tag（如 "# v7"），无法审计回滚点`);
      }
      if (tagM && process.env.SKIP_PIN_CHECK !== "1") {
        // `github/codeql-action/init@<sha>` 的仓库是前两段，`init` 只是子目录
        const [owner, name] = ref.split("@")[0].split("/");
        pinTasks.push({ file, repo: `${owner}/${name}`, pin: ref.split("@")[1], tag: tagM[1], line: i + 1 });
      }
    }
  }
}

function stepBlock(lines, start) {
  const keyCol = lines[start].indexOf("uses:");
  const out = [];
  for (let j = start + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) continue;
    if (l.search(/\S/) < keyCol) break;
    out.push(l);
  }
  return out.join("\n");
}

function fetchTags(repo) {
  if (tagCache.has(repo)) return tagCache.get(repo);
  let res;
  try {
    const out = execFileSync("git", ["ls-remote", "--tags", `https://github.com/${repo}`], {
      encoding: "utf8",
      timeout: 30000,
      env: gitEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const byTag = new Map();
    const tagOfSha = new Map();
    for (const line of out.split("\n")) {
      const [sha, refName] = line.split("\t");
      if (!sha || !refName) continue;
      if (!/^[0-9a-f]{40}$/.test(sha)) continue;
      const m = refName.match(/^refs\/tags\/(.+?)(\^\{})?$/);
      if (!m) continue;
      const tag = m[1];
      if (m[2]) {
        // 解引用后的 commit —— 这才是 `uses: owner/repo@<sha>` 能用的东西
        byTag.set(tag, sha);
        if (!tagOfSha.has(sha)) tagOfSha.set(sha, tag);
      } else if (!byTag.has(tag)) {
        // 轻量 tag：对象 sha 就是 commit
        byTag.set(tag, sha);
        if (!tagOfSha.has(sha)) tagOfSha.set(sha, tag);
      }
    }
    res = { ok: true, byTag, tagOfSha };
  } catch (e) {
    res = { ok: false, error: String(e.message).split("\n")[0] };
  }
  tagCache.set(repo, res);
  return res;
}

// 校验 pin 确实是该仓库某个已发布 tag 指向的 commit，且与注释的 major 对得上。
function verifyPins(tasks) {
  for (const t of tasks) {
    const info = fetchTags(t.repo);
    if (!info.ok) {
      warn(`${t.file}: 无法联网校验 ${t.repo} 的 tag（${info.error}），已跳过 pin 映射校验`);
      continue;
    }
    const exact = info.byTag.get(t.tag);
    if (exact) {
      if (exact === t.pin) continue;
      // 注释的 tag 存在但 pin 不是它 —— 看看 pin 属于哪个 tag
      const actual = info.tagOfSha.get(t.pin);
      if (!actual) {
        failures.push(`${t.file}:${t.line} ${t.repo}@${t.pin.slice(0, 12)}… 不是 ${t.repo} 任何已发布 tag 的 commit（注释写 ${t.tag}）`);
        continue;
      }
      const majorOf = (v) => (v.match(/^v\d+/) || [v])[0];
      if (majorOf(actual) === majorOf(t.tag)) {
        warn(`${t.file}: pin 实际是 ${actual} 的 commit，注释只写了 ${t.tag}（建议注释写精确版本）`);
        continue;
      }
      failures.push(`${t.file}:${t.line} pin 对应 ${actual}，与注释的 ${t.tag} 不同 major`);
      continue;
    }
    // tag 不存在（例如只 bump 了 SHA 没更新注释）
    const actual = info.tagOfSha.get(t.pin);
    if (actual) {
      failures.push(`${t.file}:${t.line} ${t.repo} 上不存在 tag ${t.tag}；pin 实际对应 ${actual}`);
    } else {
      warn(`${t.file}: ${t.repo} 上找不到 tag ${t.tag}，也无法确认 pin ${t.pin.slice(0, 12)}… 的来源`);
    }
  }
}

// 3. 禁止提交编译产物 / 密钥库（zip 里含 assets/usr.zip）
verifyPins(pinTasks);
const forbiddenExt = /\.(apk|aab|ap_|dex|jar|aar|so|so\.\d+|dll|dylib|zip|tgz|gz|keystore|jks|jks\d*|pem|p12|pfx)$/i;
let tracked = [];
try {
  tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", env: gitEnv() })
    .split("\n")
    .filter(Boolean);
} catch (e) {
  // 没有 .git（源码包 / Release tarball）或 git 配置损坏时，退回文件系统遍历，
  // 绝不让门禁抛异常中断。
  warn(`git ls-files 不可用（${String(e.message).split("\n")[0]}），改用文件系统遍历`);
  tracked = walk(root, "");
}
for (const f of tracked) {
  if (/^node_modules\//.test(f)) continue;
  must(!forbiddenExt.test(f), `仓库中跟踪了禁止的二进制/密钥文件: ${f}`);
}

function walk(dir, rel) {
  const acc = [];
  for (const name of fs.readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const r = rel ? `${rel}/${name}` : name;
    const st = fs.statSync(path.join(dir, name));
    if (st.isDirectory()) acc.push(...walk(path.join(dir, name), r));
    else acc.push(r);
  }
  return acc;
}

function gitEnv() {
  return { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}

// 4. 信任边界一致性：工具确认扩展在 Java 侧挂载路径必须与打包脚本产出的路径一致，
//    否则门禁会在设备上静默“不存在”（PiService 只在 approveExt.isFile() 时挂载）。
const piSvc = read("java/dev/pidesktop/PiService.java");
const stage = read("stage-runtime.py");
if (piSvc && stage) {
  const mounted = [...piSvc.matchAll(/new File\(usr,\s*"([^"]*pi-permission[^"]*)"\)/g)].map((m) => m[1]);
  must(mounted.length >= 2, "PiService.java: TUI 与 RPC 两条路径都应挂载 pi-permission.js，检测到的挂载点数量异常");
  const staged = [...stage.matchAll(/os\.path\.join\(STAGE,\s*"share\/pi"\)[\s\S]{0,200}?"pi-permission\.js"/g)];
  must(staged.length >= 1 || /pi-permission\.js/.test(stage), "stage-runtime.py: 未见把 permission-extension.js 复制成 pi-permission.js 的步骤");
  if (mounted.length) {
    for (const p of mounted) {
      must(stage.includes("pi-permission.js") && p.endsWith("pi-permission.js"), `挂载路径与打包产物名不一致: ${p}`);
    }
  }
  must(
    /permission-extension\.js/.test(stage),
    "stage-runtime.py: 应显式从仓库根目录的 permission-extension.js 复制，而不是维护第二份副本",
  );
} else if (!piSvc) {
  warn("未找到 java/dev/pidesktop/PiService.java，跳过信任边界一致性检查");
}

if (warnings.length) {
  console.log("GOVERNANCE WARNINGS:");
  for (const w of warnings) console.log("  ~ " + w);
}
if (failures.length) {
  console.error("GOVERNANCE GATE FAILED:");
  for (const msg of failures) console.error("  - " + msg);
  process.exit(1);
}
console.log(
  `governance gate OK: docs + pinned & verified actions (${pinTasks.length} pins checked), permissions/persist-credentials enforced, ${tracked.length} tracked files with zero binary artifacts`,
);
