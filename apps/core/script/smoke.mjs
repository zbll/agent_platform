/** 冒烟脚本：连上 core WS 服务，跑一轮「发起 → 审批 → 拒绝」闭环。 */
// 用法: 先 `bun run core`，再 `bun script/smoke.mjs`
// 也验证 token 流式事件（mock 默认文本答复分片 4 字符输出，脚本逐条打印）。

const BASE_URL = process.env.AGENT_URL ?? "ws://127.0.0.1:8765";
// core 设置 AGENT_WS_TOKEN 时，握手需带同一 token（查询参数，浏览器/脚本同法）。
const TOKEN = process.env.AGENT_WS_TOKEN?.trim();
const URL_ = TOKEN ? (() => {
  const u = new URL(BASE_URL);
  u.searchParams.set("token", TOKEN);
  return u.toString();
})() : BASE_URL;

const ws = new WebSocket(URL_);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", (e) => reject(new Error(`连接失败: ${e.message ?? ""}`)), { once: true });
});

let seq = 0;
const pending = new Map();
/**
 * 发一条 JSON-RPC 请求并等待对应响应。
 * @param {string} method 协议 method（如 `run.invoke`）。
 * @param {object} [params] 请求参数。
 * @returns {Promise<unknown>} 解析后的 `result`；失败 reject 错误消息（事件消息被忽略）。
 */
function call(method, params) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMsg = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id === undefined) return; // 事件消息，跳过
      if (msg.id !== id) return;
      ws.removeEventListener("message", onMsg);
      msg.ok ? resolve(msg.result) : reject(new Error(msg.error));
    };
    ws.addEventListener("message", onMsg);
  });
}

/**
 * 监听某会话的事件流，把 interrupt 内容记到返回对象里供后续断言/驱动。
 * @param {string} sessionId 目标会话。
 * @returns {{ action: object|null }} `action` 在收到 interrupt 事件后被填充。
 */
function watch(sessionId) {
  const captured = { action: null };
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id !== undefined || msg.sessionId !== sessionId) return;
    switch (msg.kind) {
      case "interrupt":
        captured.action = msg.action;
        console.log("  [事件] interrupt:", msg.action.kind, msg.action.calls?.map((c) => c.name));
        break;
      case "state":
        console.log("  [事件] state:", msg.node);
        break;
      case "done":
        console.log("  [事件] done");
        break;
      default:
        console.log("  [事件]", msg.kind);
    }
  });
  return captured;
}

const watchSessions = new Map();

try {
  console.log("连上", BASE_URL);
  const tools = await call("tools.list", {});
  console.log("可用工具:", tools.map((t) => `${t.name}(${t.risk})`).join(", "));

  const session = await call("session.create", {});
  console.log("创建会话:", session.id);
  watchSessions.set(session.id, watch(session.id));

  console.log("-> 发起：帮我记录一下");
  const res1 = await call("run.invoke", { sessionId: session.id, content: "帮我记录一下" });
  console.log("invoke 结果:", JSON.stringify(res1));

  const watcher = watchSessions.get(session.id);
  const action = watcher.action;
  if (action) {
    // 重启/切换会话后的恢复入口：从 checkpoint 查询挂起审批。
    const pending = await call("session.pending", { sessionId: session.id });
    if (!pending || pending.kind !== "tool_approval") {
      throw new Error("session.pending 未返回挂起的工具审批");
    }
    const list = await call("session.list", {});
    if (!list.find((s) => s.id === session.id)?.pending) {
      throw new Error("session.list 未标注 pending");
    }
    console.log("挂起查询: OK", pending.calls?.map((c) => c.name));

    console.log("-> 拒绝所有工具调用");
    const res2 = await call("run.resume", { sessionId: session.id, decision: { kind: "tool_approval", allows: [] } });
    console.log("resume 结果:", JSON.stringify(res2));
    if ((await call("session.pending", { sessionId: session.id })) !== null) {
      throw new Error("恢复后 session.pending 应为 null");
    }
  }

  const msgs = await call("session.get", { sessionId: session.id });
  console.log("最终消息数:", msgs.length);
  console.log("最后一条:", msgs.at(-1)?.content);

  // 协议同步：验证分支复制与上下文截断。
  const fork = await call("session.fork", { sessionId: session.id, keep: msgs.length });
  const forkedMsgs = await call("session.get", { sessionId: fork.id });
  if (forkedMsgs.length !== msgs.length) throw new Error("session.fork 消息数不一致");
  await call("session.truncate", { sessionId: fork.id, keep: 1 });
  const truncated = await call("session.get", { sessionId: fork.id });
  if (truncated.length !== 1) throw new Error("session.truncate 未按预期截断");
  await call("session.delete", { sessionId: fork.id });
  console.log("分支/截断验证: OK");

  console.log("SMOKE OK");
} finally {
  ws.close();
  process.exit(0);
}