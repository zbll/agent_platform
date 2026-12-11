/** 冒烟脚本：连上 core WS 服务，跑一轮「发起 → 审批 → 拒绝」闭环。 */
// 用法: 先 `bun run core`，再 `bun script/smoke.mjs`

const URL_ = process.env.AGENT_URL ?? "ws://127.0.0.1:8765";

const ws = new WebSocket(URL_);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", (e) => reject(new Error(`连接失败: ${e.message ?? ""}`)), { once: true });
});

let seq = 0;
const pending = new Map();
/** 发请求并等响应（id 匹配）。事件不在这里输出。 */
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

/** 打印事件流，记录中断内容。 */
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
  console.log("连上", URL_);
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
    console.log("-> 拒绝所有工具调用");
    const res2 = await call("run.resume", { sessionId: session.id, action: "approve", decision: { allows: [] } });
    console.log("resume 结果:", JSON.stringify(res2));
  }

  const msgs = await call("session.get", { sessionId: session.id });
  console.log("最终消息数:", msgs.length);
  console.log("最后一条:", msgs.at(-1)?.content);
  console.log("SMOKE OK");
} finally {
  ws.close();
  process.exit(0);
}