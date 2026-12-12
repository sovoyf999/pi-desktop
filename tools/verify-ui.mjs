// Pi Desktop UI gate: boots the real assets in jsdom with a stubbed Android bridge.
// Catches broken selectors, missing sheets, brand regressions and JS exceptions before packaging.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 不要用正则“剥离” <script> 标签：那是把正则当 HTML 清洗器用（CodeQL js/bad-tag-filter，high）。
// 下面 JSDOM 已用 runScripts: "outside-only"，页面里的 <script src=...> 根本不会被取回或执行，
// 真正要加载的 5 个脚本由后面的显式 w.eval() 循环负责，所以这里直接读原文即可。
const html = fs.readFileSync(path.join(root, "assets/index.html"), "utf8");
const errors = [];
const bridge = {
  ready() {}, startRpc() {}, restartRpc() {}, rpcSend() {}, send() {}, resize() {},
  startTty() {}, startShell() {}, action() {}, takePhoto() {}, setThemeChrome() {},
  getApproveTools() { return true; }, setApproveTools() {},
  getPiSettings() { return JSON.stringify({ approve_tools: true, approve_bash: true, approve_edit: true, approve_write: true, tool_bash: true, tool_read: true, tool_edit: true, tool_write: true, skills: true, mcp: true, extensions: true, think_default: "medium" }); },
  setPiPref() {},
  listSessions() { return '[{"path":"/a.jsonl","name":"alpha","time":1796978000000}]'; },
  listFiles() { return "[]"; }, readFile() { return "{}"; }, saveFile() { return '{"ok":true}'; },
  mkdir() { return '{"ok":true}'; }, renameSession() { return '{"ok":true}'; },
  deleteSession() { return '{"ok":true}'; }, shareSession() { return '{"ok":true}'; },
  saveApiKey() { return "ok"; }, saveCustomProvider() { return "ok"; },
  workspacePath() { return "/data/x"; }, listProjects() { return "[]"; },
  selectProject() { return '{"ok":true}'; }, readPiConfig() { return '{"ok":true,"content":"{}"}'; },
  savePiConfig() { return '{"ok":true}'; }, listBookmarks() { return "[]"; },
  addBookmark() { return '{"ok":true}'; }, deleteBookmark() { return '{"ok":true}'; },
  importFile() { return '{"ok":true,"path":"x"}'; },
  listPiExtensions() { return '{"extensions":["a.ts"],"skills":[],"prompts":[],"mcp":["m1"]}'; },
  writePiSkill() { return '{"ok":true}'; },
  searchSessions() { return '[{"path":"/a.jsonl","name":"a","snippet":"hello","time":1}]'; },
  listRecentFiles() { return '[{"name":"a.txt","path":"a.txt","size":2,"time":1}]'; },
  startVoice() {}, stopVoice() {}, setSchedules() {},
  copyText() {}, openUrl() {}, openOAuth() {}, authInput() {}, authCancel() {},
};
const dom = new JSDOM(html, {
  url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true,
  beforeParse(w) {
    w.AndroidBridge = bridge;
    w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  },
});
const w = dom.window;
for (const f of ["xterm.js", "addon-fit.js", "marked.js", "purify.js", "app.js"]) {
  try { w.eval(fs.readFileSync(path.join(root, "assets", f), "utf8")); }
  catch (e) { errors.push(f + ": " + e.message); }
}
const d = w.document;
const must = (ok, msg) => { if (!ok) errors.push(msg); };
must(d.title === "Pi", "title is not Pi");
must(!/Claude|cccodroid|\bccc\b/i.test(d.body.textContent), "visible brand leftovers");
must(!!d.getElementById("plusSheet"), "missing plus sheet");
must(!!d.getElementById("extuiSheet"), "missing tool confirmation sheet");
must(!!d.getElementById("schedSheet"), "missing scheduler sheet");
must(!!d.getElementById("lineageSheet"), "missing lineage sheet");
must(!!d.getElementById("extSheet"), "missing extensions sheet");
must(!!d.getElementById("voiceBtn"), "missing voice button");
must(!!d.getElementById("accessChip"), "missing access chip");
const click = (id) => d.getElementById(id).click();
click("drawerSettings");
must(!d.getElementById("settingsSheet").classList.contains("hidden"), "settings did not open");
must(d.querySelectorAll(".mi-switch").length >= 10, "MiuiX settings switches missing");
must(!!d.getElementById("allowAll") && !!d.getElementById("editAppendPrompt"), "settings sections missing");
click("allowAll");
must(w.piBack() === true, "back did not close settings");
must(d.getElementById("settingsSheet").classList.contains("hidden"), "settings still visible after back");
click("drawerSettings");
click("drawerSched");
must(!d.getElementById("schedSheet").classList.contains("hidden"), "scheduler did not open");
click("schedClose");
click("drawerLineage");
must(!d.getElementById("lineageSheet").classList.contains("hidden"), "lineage did not open");
click("lineageClose");
click("drawerUsage");
must(!d.getElementById("usageSheet").classList.contains("hidden"), "usage did not open");
click("usageClose");
click("drawerBookmarks");
must(!d.getElementById("bookmarkSheet").classList.contains("hidden"), "bookmarks did not open");
click("bookmarkClose");
click("drawerExt");
must(!d.getElementById("extSheet").classList.contains("hidden"), "extensions did not open");
must(!!d.querySelector(".ext-preset"), "extension presets missing");
click("extClose");
click("drawerLibrary");
must(!d.getElementById("librarySheet").classList.contains("hidden"), "library did not open");
click("libraryClose");
click("searchBtn");
must(!d.getElementById("searchSheet").classList.contains("hidden"), "search did not open");
const si = d.getElementById("searchInput"); si.value = "hello"; si.dispatchEvent(new w.Event("input"));
click("searchClose");
w.piRpc(Buffer.from(JSON.stringify({ type: "extension_ui_request", id: "u1", method: "confirm", title: "允许？", message: "echo x" })).toString("base64"));
must(!d.getElementById("extuiSheet").classList.contains("hidden"), "extension confirmation did not open");
must(w.piBack() === true, "back did not close extension confirmation");
must(d.getElementById("extuiSheet").classList.contains("hidden"), "extension confirmation still visible after back");
w.close();
if (errors.length) {
  console.error("UI GATE FAILED:");
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log("UI gate OK: boot, sheets, brand, extension confirmation");