// Permission extension gate: a mock OpenAI endpoint asks Pi to run `bash`,
// the extension must emit extension_ui_request; allow runs it, deny blocks it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const R = path.join(root, "build/runtime");
const EXT = path.join(root, "permission-extension.js");
const port = 18101;

function mockServer() {
  let calls = 0;
  const s = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      if (!req.url.includes("/chat/completions")) { res.statusCode = 404; return res.end(); }
      calls++;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (o) => res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "mock-model", choices: [{ index: 0, delta: o, finish_reason: null }] }) + "\n\n");
      if (calls === 1) {
        send({ role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "echo permission-test" }) } }] });
        res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "mock-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }) + "\n\n");
      } else {
        send({ role: "assistant", content: "工具执行完了。" });
        res.write("data: " + JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "mock-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\n");
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return { server: s, port };
}

function run(confirm) {
  return new Promise(async (resolve, reject) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-perm-"));
    fs.mkdirSync(path.join(home, ".pi/agent"), { recursive: true });
    fs.mkdirSync(path.join(home, "ws"), { recursive: true });
    fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
    fs.writeFileSync(path.join(home, ".pi/agent/models.json"), JSON.stringify({
      $schema: "https://pi.dev/schemas/models.schema.json",
      providers: { mock: { name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", authHeader: true, apiKey: "local", models: [{ id: "mock-model", name: "Mock", contextWindow: 128000 }] } }
    }, null, 2));
    const { server } = mockServer();
    await new Promise((r) => server.listen(port, "127.0.0.1", r));
    const env = {
      HOME: home, TMPDIR: path.join(home, "tmp"), PWD: path.join(home, "ws"),
      PATH: R + "/bin:/system/bin:/system/xbin", LD_LIBRARY_PATH: R + "/lib",
      SHELL: R + "/bin/bash", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8",
      OPENSSL_CONF: R + "/etc/tls/openssl.cnf", SSL_CERT_FILE: R + "/etc/tls/cert.pem",
      SSL_CERT_DIR: R + "/etc/tls/certs", OPENSSL_MODULES: R + "/lib/ossl-modules",
      PI_APPROVE_TOOLS: "1"
    };
    const child = spawn(R + "/bin/node", [R + "/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      "--mode", "rpc", "--session-dir", path.join(home, "sess"), "--model", "mock/mock-model", "--extension", EXT],
      { cwd: path.join(home, "ws"), env });
    let buf = "", ui = 0, toolEnd = null;
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === "extension_ui_request") {
          ui++;
          child.stdin.write(JSON.stringify({ type: "extension_ui_response", id: ev.id, confirmed: confirm }) + "\n");
        }
        if (ev.type === "tool_execution_end") toolEnd = ev;
      }
    });
    child.stderr.on("data", () => {});
    setTimeout(() => child.stdin.write(JSON.stringify({ type: "prompt", message: "跑个命令" }) + "\n"), 900);
    setTimeout(() => {
      child.kill();
      server.close();
      resolve({ ui, toolEnd });
    }, 6000);
  });
}

const allow = await run(true);
if (allow.ui < 1) { console.error("FAIL: allow run did not request confirmation"); process.exit(1); }
if (!allow.toolEnd || allow.toolEnd.isError) { console.error("FAIL: allowed tool did not run"); process.exit(1); }
const deny = await run(false);
if (deny.ui < 1) { console.error("FAIL: deny run did not request confirmation"); process.exit(1); }
if (!deny.toolEnd || !deny.toolEnd.isError) { console.error("FAIL: denied tool was not blocked"); process.exit(1); }
console.log("permission gate OK: allow runs, deny blocks");