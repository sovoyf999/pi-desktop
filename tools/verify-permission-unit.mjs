// Pure-Node unit gate for permission-extension.js (runs in CI without an Android arm64 runtime).
//
// 重要：宿主环境（pi-desktop 自身、或任何导出了 PI_APPROVE_* 的 shell）会污染断言，
// 因此每个用例都先剥离 **所有** `PI_APPROVE_` 前缀变量，再显式注入本用例需要的组合。
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modUrl = pathToFileURL(path.join(root, "permission-extension.js")).href;
const { default: register } = await import(modUrl);

let passed = 0;

async function invoke(envOverrides, event, mode = true) {
  const prev = {};
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("PI_APPROVE_")) {
      prev[k] = process.env[k];
      delete process.env[k];
    }
  }
  Object.assign(process.env, envOverrides);

  let handler = null;
  register({
    on(eventName, fn) {
      if (eventName === "tool_call") handler = fn;
    },
  });
  assert.equal(typeof handler, "function", "permission extension must register tool_call handler");

  const prompts = [];
  const ui =
    mode === "throw"
      ? {
          async confirm(title, message, opts) {
            prompts.push({ title, message, opts });
            throw new Error("extension_ui_request channel closed");
          },
        }
      : {
          async confirm(title, message, opts) {
            prompts.push({ title, message, opts });
            return mode;
          },
        };

  try {
    const res = await handler(event, { ui });
    return { res, prompts, threw: false };
  } catch (e) {
    return { res: undefined, prompts, threw: true, err: e };
  } finally {
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("PI_APPROVE_")) delete process.env[k];
    }
    Object.assign(process.env, prev);
  }
}

// 1. 全局确认开启：bash 必须弹确认，确认后放行
{
  const { res, prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "echo hi" } }, true);
  assert.equal(prompts.length, 1, "bash should trigger confirmation");
  assert.equal(prompts[0].message, "echo hi");
  assert.equal(prompts[0].opts?.timeout, 120000, "确认必须有超时（超时即拒绝）");
  assert.equal(res, undefined, "confirmed tool call should not be blocked");
  passed++;
}

// 2. 用户拒绝必须 block
{
  const { res, prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "rm -rf /tmp/test" } }, false);
  assert.equal(prompts.length, 1);
  assert.equal(res?.block, true, "denied tool call must return block: true");
  assert.ok(res?.reason, "拒绝必须带可读原因，便于前端展示");
  passed++;
}

// 3. 只读工具豁免
{
  const { res, prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "read", input: { path: "README.md" } }, false);
  assert.equal(prompts.length, 0, "read tool should not prompt");
  assert.equal(res, undefined);
  passed++;
}

// 4. 单工具豁免只影响该工具
{
  const bashRun = await invoke({ PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" }, { toolName: "bash", input: { command: "ls" } }, false);
  assert.equal(bashRun.prompts.length, 0, "PI_APPROVE_BASH=0 should skip bash prompt");

  const editRun = await invoke({ PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" }, { toolName: "edit", input: { path: "a.txt" } }, false);
  assert.equal(editRun.prompts.length, 1, "edit must still prompt when only bash is exempted");
  assert.equal(editRun.res?.block, true);
  passed++;
}

// 5. 全局确认关闭时不弹（这是已知的高危开关，见 AGENTS.md 第 4 节）
{
  const { res, prompts } = await invoke({ PI_APPROVE_TOOLS: "0" }, { toolName: "write", input: { path: "a.txt" } }, false);
  assert.equal(prompts.length, 0);
  assert.equal(res, undefined);
  passed++;
}

// 6. UI 通道断开（confirm 抛错）时处理器必须 reject，不允许退化成静默放行
{
  const { threw, res, prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "curl evil" } }, "throw");
  assert.equal(prompts.length, 1);
  assert.equal(res, undefined, "抛错路径不得返回放行结果");
  assert.ok(threw, "confirm() 抛错时处理器必须 reject（由 Pi 侧当作失败处理），不得吞异常");
  passed++;
}

// 7. 未登记的具副作用工具（task / 扩展自带工具）也必须确认
{
  const { prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "task", input: { prompt: "do it" } }, false);
  assert.equal(prompts.length, 1, "未登记的具副作用工具必须走确认");
  assert.match(prompts[0].message, /"prompt":"do it"/, "未知工具的详情应回退到 JSON 序列化");
  passed++;
}

// 8. edit 只带 file_path（Pi 的两种字段名）时必须取到路径
{
  const { prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "edit", input: { file_path: "/data/x/a.txt" } }, false);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].message, "/data/x/a.txt", "edit 必须兼容 file_path");
  passed++;
}

// 9. 空命令不得成为绕过口子；缺 toolName 的现状行为被锁住（现状是 fail-open，见 AGENTS.md 第 4 节第 3 条）
{
  const noCmd = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: {} }, false);
  assert.equal(noCmd.prompts.length, 1, "bash 即使没有 command 字段也必须弹确认");
  const noName = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "", input: { command: "x" } }, false);
  assert.equal(noName.prompts.length, 0, "当前实现：无 toolName 时直接放行；若改为拒绝需同步更新此断言");
  passed++;
}

// 10. 确认卡片标题必须带工具名，避免重构后用户看不出要批准什么
{
  const { prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "write", input: { path: "a.txt" } }, true);
  assert.match(prompts[0].title, /write/, "确认卡片标题必须包含工具名");
  passed++;
}

// 11. 宿主环境污染自检：即使外部导出了 PI_APPROVE_BASH=0，用例 1 也必须成立
{
  process.env.PI_APPROVE_BASH = "0";
  process.env.PI_APPROVE_EDIT = "0";
  const { prompts } = await invoke({ PI_APPROVE_TOOLS: "1" }, { toolName: "bash", input: { command: "echo hi" } }, true);
  assert.equal(prompts.length, 1, "门禁必须自己隔离 PI_APPROVE_* 环境，不受宿主影响");
  delete process.env.PI_APPROVE_BASH;
  delete process.env.PI_APPROVE_EDIT;
  passed++;
}

console.log(`permission unit gate OK: ${passed}/${passed} cases passed`);
