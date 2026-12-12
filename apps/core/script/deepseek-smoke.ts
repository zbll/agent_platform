/**
 * 真实 provider（DeepSeek / OpenAI 兼容）端到端冒烟。
 * 验证：真实模型 → 绑定工具 schema → 发起工具调用 → 审批挂起 → 批准 → 写文件 → 收尾。
 *
 * 用法（这是开发脚本，key 直接取自 AGENT_API_KEY 环境变量，仅用于本次运行）：
 *   AGENT_MODEL_PROVIDER=openai-compatible \
 *   AGENT_MODEL_NAME=deepseek-chat \
 *   AGENT_BASE_URL=https://api.deepseek.com \
 *   AGENT_API_KEY=sk-xxxx \
 *   bun script/deepseek-smoke.ts
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config";
import { AgentRuntime } from "../src/server/runtime";

const base = loadConfig();
const envKey = process.env.AGENT_API_KEY;
if (!base.baseUrl || !envKey) {
  console.error("缺少 AGENT_BASE_URL / AGENT_API_KEY，跳过真实调用。");
  process.exit(1);
}
const cfg = { ...base, apiKey: envKey };
console.log(`provider=${cfg.provider}  model=${cfg.model}`);

const rt = new AgentRuntime(cfg, { dbPath: ":memory:" });
const wsDir = await mkdtemp(join(tmpdir(), "ap-smoke-"));
const session = rt.createSession(wsDir);

const events: unknown[] = [];
const outcome1 = await rt.invoke(
  session.id,
  "请调用 write_memo 工具，把一句话记进 note.md：今天完成了 M2 必备功能。",
  (e) => events.push(e),
);
console.log("invoke 完成?", outcome1.finished);

const intr = events.find((e) => (e as { kind?: string }).kind === "interrupt") as
  | { kind: "interrupt"; action: { kind: string; calls: { id: string; name: string; risk: string }[] } }
  | undefined;

if (!intr) {
  const last = (await rt.messages(session.id)).at(-1);
  console.log("事件序列:", (events as { kind: string }[]).map((e) => e.kind).join(" -> "));
  const err = events.find((e) => (e as { kind?: string }).kind === "error") as { error?: string } | undefined;
  if (err) console.log("运行错误:", err.error);
  console.log("消息数量:", (await rt.messages(session.id)).length);
  console.log("最后一条:", last?.role, "|", last?.content?.slice(0, 160));
} else {
  const calls = intr.action.calls;
  console.log("审批请求:", intr.action.kind, calls.map((c) => `${c.name}(risk=${c.risk})`).join(", "));
  const events2: unknown[] = [];
  const outcome2 = await rt.resume(
    session.id,
    { allows: calls.map((c) => c.id) },
    (e) => events2.push(e),
  );
  console.log("resume 完成?", outcome2.finished);
  const last = (await rt.messages(session.id)).filter((m) => m.role !== "tool").at(-1);
  console.log("模型最终答复:", last?.content?.slice(0, 200));
}

const memo = join(wsDir, "note.md");
try {
  console.log("note.md 内容:", (await readFile(memo, "utf8")).slice(0, 120));
} catch {
  console.log("note.md 未生成");
}

await rm(wsDir, { recursive: true, force: true });
process.exit(0);