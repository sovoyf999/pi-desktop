// Pure-Node unit gate for permission-extension.js (runs in CI without Android arm64 runtime).
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const modUrl = pathToFileURL(path.join(root, "permission-extension.js")).href;
const { default: register } = await import(modUrl);

async function invoke(envOverrides, event, confirmResult = true) {
  const prev = {};
  const keys = ["PI_APPROVE_TOOLS", "PI_APPROVE_BASH", "PI_APPROVE_EDIT", "PI_APPROVE_WRITE"];
  for (const k of keys) {
    prev[k] = process.env[k];
    delete process.env[k];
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
  const ctx = {
    ui: {
      async confirm(title, message, opts) {
        prompts.push({ title, message, opts });
        return confirmResult;
      },
    },
  };

  try {
    const res = await handler(event, ctx);
    return { res, prompts };
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

// 1. Global approval enabled: bash must prompt and allow when confirmed
{
  const { res, prompts } = await invoke(
    { PI_APPROVE_TOOLS: "1" },
    { toolName: "bash", input: { command: "echo hi" } },
    true,
  );
  assert.equal(prompts.length, 1, "bash should trigger confirmation");
  assert.equal(prompts[0].message, "echo hi");
  assert.equal(prompts[0].opts?.timeout, 120000);
  assert.equal(res, undefined, "confirmed tool call should not be blocked");
}

// 2. Global approval enabled: denied bash must block
{
  const { res, prompts } = await invoke(
    { PI_APPROVE_TOOLS: "1" },
    { toolName: "bash", input: { command: "rm -rf /tmp/test" } },
    false,
  );
  assert.equal(prompts.length, 1);
  assert.equal(res?.block, true, "denied tool call must return block: true");
}

// 3. Read-only tool is exempt
{
  const { res, prompts } = await invoke(
    { PI_APPROVE_TOOLS: "1" },
    { toolName: "read", input: { path: "README.md" } },
    false,
  );
  assert.equal(prompts.length, 0, "read tool should not prompt");
  assert.equal(res, undefined);
}

// 4. Per-tool override PI_APPROVE_BASH=0 skips bash only
{
  const bashRun = await invoke(
    { PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" },
    { toolName: "bash", input: { command: "ls" } },
    false,
  );
  assert.equal(bashRun.prompts.length, 0, "PI_APPROVE_BASH=0 should skip bash prompt");

  const editRun = await invoke(
    { PI_APPROVE_TOOLS: "1", PI_APPROVE_BASH: "0" },
    { toolName: "edit", input: { path: "a.txt" } },
    false,
  );
  assert.equal(editRun.prompts.length, 1, "edit must still prompt when only bash is exempted");
  assert.equal(editRun.res?.block, true);
}

// 5. Global approval disabled skips confirmation
{
  const { res, prompts } = await invoke(
    { PI_APPROVE_TOOLS: "0" },
    { toolName: "write", input: { path: "a.txt" } },
    false,
  );
  assert.equal(prompts.length, 0);
  assert.equal(res, undefined);
}

console.log("permission unit gate OK: 5/5 cases passed");
