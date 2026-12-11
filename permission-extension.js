/**
 * Pi Desktop tool confirmation.
 *
 * Android 侧通过 RPC 的 extension_ui_request 弹确认框；用户拒绝时这次工具调用被拦下。
 * PI_APPROVE_TOOLS=0 时完全不问（设置里可以关）。
 */
export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    if (process.env.PI_APPROVE_TOOLS !== "1") return;
    const name = event && event.toolName;
    if (!name || name === "read") return;
    const perTool = process.env["PI_APPROVE_" + String(name).toUpperCase()];
    if (perTool === "0") return;
    const input = (event && event.input) || {};
    let detail = "";
    if (name === "bash") detail = String(input.command || "");
    else if (name === "edit" || name === "write") detail = String(input.path || input.file_path || "");
    else {
      try { detail = JSON.stringify(input); } catch { detail = String(input); }
    }
    const ok = await ctx.ui.confirm("允许 Pi 使用「" + name + "」？", String(detail).slice(0, 800), { timeout: 120000 });
    if (!ok) return { block: true, reason: "用户在 Pi Desktop 里拒绝了这次工具调用" };
  });
}