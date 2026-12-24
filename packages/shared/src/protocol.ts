// 前后端 WebSocket 协议（JSON-RPC 风格）。
//
// 这是前端 ⇄ core(sidecar) 之间唯一的通信契约：
// - 请求/响应：客户端发起，服务端逐条应答（`{ id }` 关联）；
// - 事件流：服务端主动推送（无 `id`，前端凭 `kind` 识别）。
//
// 协议稳定后换任何客户端壳（桌面壳、CLI）都不动核心。所有消息体经 zod
// 校验（{zRequest}），非法消息在 server 层被拒绝并返回错误响应。
//
// 消息示例见各 schema 的 `@example`；完整调用流程可对照 apps/core/script/smoke.mjs。
import { z } from "zod";
import type { AgentMeta, ApprovalDecision, PendingAction, ToolEventPayload } from "./types";

/* ==================== 请求 ==================== */

/** JSON-RPC 请求 id：客户端自增序号，服务端原样带回。 */
const zId = z.union([z.number(), z.string()]);

/**
 * 请求消息的 zod 校验器（按 `method` 判别合法请求）。
 *
 * 判别式联合的好处：非法 method 或字段缺失会在解析阶段整条拒绝，
 * 服务端无需逐 method 手工校验。`params` 均以 `sessionId` 定位会话。
 *
 * @example 发起一轮运行：
 * ```json
 * { "id": 1, "method": "run.invoke", "params": { "sessionId": "aaa", "content": "帮我记录一下" } }
 * ```
 * @example 恢复一次审批：
 * ```json
 * { "id": 2, "method": "run.resume", "params": { "sessionId": "aaa", "decision": { "kind": "tool_approval", "allows": ["call_01"] } } }
 * ```
 * @example 回答一次澄清：
 * ```json
 * { "id": 3, "method": "run.resume", "params": { "sessionId": "aaa", "decision": { "kind": "ask_user", "answer": "用周报格式" } } }
 * ```
 */
export const zRequest = z.discriminatedUnion("method", [
  z.object({
    id: zId,
    method: z.literal("session.create"),
    params: z.object({ workspace: z.string().optional() }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("session.get"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.pending"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("context.get"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.update"),
    params: z.object({
      sessionId: z.string(),
      /** 新标题（重命名）；缺省则不改。 */
      title: z.string().min(1).optional(),
      /** 置顶开关；缺省则不改。 */
      pinned: z.boolean().optional(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.delete"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.fork"),
    params: z.object({
      sessionId: z.string(),
      /** 保留前多少条消息（含第 keep 条之前的内容，即只复制到该位置）。 */
      keep: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.truncate"),
    params: z.object({
      sessionId: z.string(),
      /** 只保留前 keep 条消息，其余从上下文中移除。 */
      keep: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("session.compact"),
    params: z.object({
      sessionId: z.string(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("tools.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("run.invoke"),
    params: z.object({ sessionId: z.string(), content: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("run.resume"),
    params: z.object({
      sessionId: z.string(),
      // 判别式联合：工具审批用 allows/edited/always，澄清回答用 answer。
      decision: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("tool_approval"),
          allows: z.array(z.string()),
          edited: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
          /** 本会话内免审批的工具名（批准后不再询问）。 */
          always: z.array(z.string()).optional(),
          /** 写入工作区权限文件（`.agent/settings.local.json`）的允许规则。 */
          alwaysRules: z
            .array(z.object({ callId: z.string(), rule: z.string().min(1) }))
            .optional(),
        }),
        z.object({
          kind: z.literal("ask_user"),
          answer: z.string(),
        }),
      ]),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("run.cancel"),
    params: z.object({ sessionId: z.string() }),
  }),
  z.object({
    id: zId,
    method: z.literal("mcp.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("mcp.set"),
    params: z.object({
      servers: z.record(
        z.string(),
        z.union([
          z.object({
            type: z.literal("stdio").optional(),
            command: z.string().min(1),
            args: z.array(z.string()).optional(),
            env: z.record(z.string(), z.string()).optional(),
            /** 是否启用；停用的不连接。 */
            enabled: z.boolean().optional(),
          }),
          z.object({
            type: z.enum(["http", "sse"]),
            /** 远端 MCP 端点（streamable HTTP / SSE）。 */
            url: z.string().url(),
            headers: z.record(z.string(), z.string()).optional(),
            /** 是否启用；停用的不连接。 */
            enabled: z.boolean().optional(),
          }),
        ]),
      ),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("config.get"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("config.check"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("config.activate"),
    params: z.object({ name: z.string().min(1) }),
  }),
  z.object({
    id: zId,
    method: z.literal("config.saveProfiles"),
    params: z.object({
      profiles: z
        .array(
          z.object({
            name: z.string().min(1),
            provider: z.string(),
            model: z.string(),
            baseUrl: z.string().optional(),
          }),
        )
        .min(1),
      /** 激活哪个配置档（须存在于 profiles 内）。 */
      active: z.string().min(1),
      /** 按配置档名提供明文 key（core 加密后落盘，不回传）。 */
      keys: z.record(z.string(), z.string()).optional(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("config.getSearch"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("config.saveSearch"),
    params: z.object({
      provider: z.enum(["bing", "tavily"]),
      /** 明文 Tavily key；留空表示保留已保存的 key。 */
      apiKey: z.string().optional(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("models.list"),
    params: z.object({
      provider: z.string(),
      baseUrl: z.string().optional(),
      /** 用哪个配置档已保存的 key 去拉取（不传则不带认证）。 */
      profileName: z.string().optional(),
      /** 直接提供明文 key（用于设置页"检查凭据"校验尚未保存的输入）。 */
      apiKey: z.string().optional(),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("skill.list"),
    params: z.object({}).optional(),
  }),
  z.object({
    id: zId,
    method: z.literal("skill.get"),
    params: z.object({ name: z.string().min(1) }),
  }),
  z.object({
    id: zId,
    method: z.literal("skill.create"),
    params: z.object({
      /** 唯一标识（目录名；1–64 字符，仅小写字母/数字/连字符，无首尾或连续连字符，与 frontmatter 的 name 一致）。 */
      name: z.string().min(1),
      /** SKILL.md 正文（含可选的 frontmatter）。 */
      content: z.string().min(1),
    }),
  }),
  z.object({
    id: zId,
    method: z.literal("skill.delete"),
    params: z.object({ name: z.string().min(1) }),
  }),
]);

/** 具体的一条合法请求（`zRequest.safeParse` 通过后即为该类型）。 */
export type RPCRequest = z.infer<typeof zRequest>;

/** 审批决策既可以从协议 zRequest 派生，也可直接作为 PendingAction 的一个载体。 */
export type { ApprovalDecision };

/* ==================== 响应 ==================== */

/**
 * 一条 JSON-RPC 响应：成功带 `result`，失败带 `error`（人类可读，通常直出）。
 */
export type RPCResponse =
  | { id: number | string | null; ok: true; result: unknown }
  | { id: number | string | null; ok: false; error: string };

/* ==================== 服务端事件流 ==================== */

/**
 * 后端 → 前端的事件流。会话消息、工具状态、审批挂起、流式 token 全部走这里；
 * 事件消息**不带 `id`**，客户端凭 `kind` 区分并更新对应 UI 区域。
 *
 * @example
 * ```json
 * { "kind": "token", "sessionId": "aaa", "text": "已为你" }
 * { "kind": "interrupt", "sessionId": "aaa", "action": { "kind": "tool_approval", "calls": [] } }
 * { "kind": "done", "sessionId": "aaa" }
 * ```
 */
export type ServerEvent =
  | { kind: "token"; sessionId: string; text: string }
  | { kind: "state"; sessionId: string; node?: string; item?: import("./types").ChatItem }
  | { kind: "tool"; sessionId: string; payload: ToolEventPayload }
  | { kind: "interrupt"; sessionId: string; action: PendingAction }
  | { kind: "done"; sessionId: string }
  | { kind: "error"; sessionId: string; error: string };

// re-export 常用类型，方便 core / desktop 一处 import。
export type { AgentMeta, ApprovalDecision as ApprovalVerdict, PendingAction, ServerEvent as EventEnvelope };
export type { ChatItem, SessionMeta, ToolCallDto } from "./types";