// Deterministic governance & OpenSSF supply-chain hygiene gate.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const failures = [];

function must(cond, msg) {
  if (!cond) failures.push(msg);
}

// 1. Required governance & security files
for (const rel of [
  "LICENSE",
  "THIRD-PARTY.md",
  "SECURITY.md",
  "AGENTS.md",
  "package-lock.json",
  ".github/dependabot.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/scorecard.yml",
]) {
  must(fs.existsSync(path.join(root, rel)), `missing required governance file: ${rel}`);
}

// 2. All third-party GitHub Actions in workflows must be pinned to 40-char commit SHAs
const wfDir = path.join(root, ".github/workflows");
if (fs.existsSync(wfDir)) {
  const files = fs.readdirSync(wfDir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
  for (const file of files) {
    const full = path.join(wfDir, file);
    const content = fs.readFileSync(full, "utf8");
    must(/^\s*permissions\s*:/m.test(content), `${file}: missing top-level or job permissions block`);
    const usesRe = /^\s*-?\s*uses:\s*([^\s#]+)/gm;
    let m;
    while ((m = usesRe.exec(content)) !== null) {
      const ref = m[1];
      if (ref.startsWith("./")) continue;
      must(
        /@[0-9a-f]{40}$/.test(ref),
        `${file}: action "${ref}" must be pinned to a 40-character commit SHA`,
      );
    }
  }
}

// 3. No compiled binary artifacts or keystores committed in git
const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const forbiddenExt = /\.(apk|aab|so|dex|jar|keystore|jks)$/i;
for (const f of tracked) {
  must(!forbiddenExt.test(f), `forbidden binary/keystore artifact tracked in git: ${f}`);
}

if (failures.length) {
  console.error("GOVERNANCE GATE FAILED:");
  for (const msg of failures) console.error("  - " + msg);
  process.exit(1);
}
console.log("governance gate OK: required docs, pinned workflow SHAs, and zero binary artifacts");
