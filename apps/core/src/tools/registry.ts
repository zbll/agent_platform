import type { ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { RiskLevel, ToolInfo } from "@agent-platform/shared";

// 工具注册表：全局单例的工具登记/查询/导出。
//
// 一个工具 = 元信息（名称/描述/参数 zod schema/风险等级）+ 执行函数（`run`）。
// 审批（评估风险）与执行（调 `run`）都从这里读，因此工具的声明即契约：
// 新增工具只需 `registerTool` 一次到位，无需改动图或协议。
//
// 副作用注册：内置工具在各模块顶部自注册（见 `registerBuiltins.ts`），
// 该模块的 import 必须放在需要工具的地方之前（如 graph.ts 顶部）；否则注册表为空。

/** 一次工具调用的运行上下文（来自图状态的 `context` 通道）。 */
export interface ToolContext {
  /** 当前会话工作区目录。为空时沙箱以进程 cwd 为边界。 */
  workspace?: string;
  /**
   * 创建 skill 的回调（由 runtime 注入，供 `create_skill` 工具把模型写好的
   * SKILL.md 落盘并注册）。未注入时 `create_skill` 会报错。
   */
  createSkill?: (name: string, content: string) => { name: string; description: string };
}

/** 已注册工具的唯一形态：schema 同时用于校验参数与生成 JSON Schema。 */
export interface RegisteredTool {
  /** 工具名（协议里 tool 事件、模型 tool_calls 的标识，注册后不可重名）。 */
  name: string;
  /** 用途描述：原样绑定给模型当工具说明，也展示在前端工具列表。 */
  description: string;
  /** 参数 zod schema（提供 `parse` 校验 + `zodToJsonSchema` 转 JSON Schema 两用）。 */
  schema: ZodTypeAny;
  /** 工具声明的风险等级（`medium`/`high` 会触发审批，见 approvalNode）。 */
  risk: RiskLevel;
  /**
   * 执行函数。
   * @param args 已通过 schema 解析的参数（`rawArgs` 需先 `schema.parse`）。
   * @param ctx  运行上下文（会话工作区）。
   * @returns 结构化的工具结果（字符串或可 JSON 序列化对象）。
   */
  run: (args: unknown, ctx: ToolContext) => Promise<string | object>;
  /**
   * 审批预览钩子：审批挂起前调用，返回展示给用户的预览（如 unified diff）。
   * 只读，不产生副作用；失败时返回 undefined（审批卡片退化为参数 JSON）。
   */
  preview?: (
    args: unknown,
    ctx: ToolContext,
  ) => Promise<{ diff?: string } | undefined> | { diff?: string } | undefined;
}

/** 注册表本体：进程内单例 Map（模块加载即存在）。 */
const registry = new Map<string, RegisteredTool>();

/**
 * 注册一个工具。重复注册同名工具直接抛错（尽早暴露命名冲突，
 * 而不是让后注册的静默覆盖先注册的实现）。
 *
 * @param tool 待注册的工具定义。
 * @throws 同名工具已注册时抛错。
 *
 * @example
 * ```ts
 * const MyToolSchema = z.object({ url: z.string().url() });
 * registerTool({
 *   name: "my_fetch",
 *   description: "抓取网页",
 *   schema: MyToolSchema,
 *   risk: "low",
 *   run: async (raw) => { const { url } = MyToolSchema.parse(raw); return { ok: true, url }; },
 * });
 * ```
 */
export function registerTool(tool: RegisteredTool): void {
  if (registry.has(tool.name)) {
    throw new Error(`工具重复注册: ${tool.name}`);
  }
  registry.set(tool.name, tool);
}

/**
 * 按名查询工具。
 *
 * @param name 工具名。
 * @returns 已注册工具；未注册返回 `undefined`（审批节点据此判为 high 风险）。
 */
export function getTool(name: string): RegisteredTool | undefined {
  return registry.get(name);
}

/**
 * 反注册一个工具（MCP 服务断开时回收）。
 *
 * @param name 工具名；不存在时静默忽略。
 */
export function unregisterTool(name: string): void {
  if (!registry.has(name)) return;
  registry.delete(name);
}

/**
 * 列出全部已注册工具。
 *
 * @returns 工具定义数组（绑定给模型的 schema、冒烟脚本枚举均走这里）。
 */
export function listTools(): RegisteredTool[] {
  return [...registry.values()];
}

/**
 * 导出工具的对外元信息（`tools.list` 协议的 data 源）。
 *
 * zod schema 会转成 JSON Schema，前端不用了解 zod。
 *
 * @returns 工具名、描述、参数 JSON Schema 与风险等级。
 */
export function listToolInfo(): ToolInfo[] {
  return listTools().map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.schema) as unknown as Record<string, unknown>,
    risk: t.risk,
  }));
}

/**
 * 审批判定：骨架阶段直接采用工具声明的风险等级。
 * 参数级策略（如写工作区敏感路径、超时上限）在 M2/M4 接入，函数签名已按
 * [工具, 参数, 上下文] 三元组预留——届时在不动调用方的前提下升级策略引擎。
 *
 * @param tool 目标工具。
 * @param _args 本次调用参数（预留：参数级策略）。
 * @param _ctx 运行上下文（预留：会话级策略，如"已免审批"）。
 * @returns 判定结果：风险等级 + 可选原因（展示用）。
 */
export function evaluateToolCall(
  tool: RegisteredTool,
  args: unknown,
  _ctx: ToolContext,
): { risk: RiskLevel; reason?: string } {
  if (tool.name === "shell_run") {
    return {
      risk: tool.risk,
      reason: "将以 shell 执行命令；命令以当前用户权限运行，可访问工作区外的文件，请确认命令内容",
    };
  }
  // git_branch 的 list 动作只读，降为 low 展示；create/switch 仍按工具声明的 high。
  if (tool.name === "git_branch" && (args as { action?: unknown } | null)?.action === "list") {
    return { risk: "low" };
  }
  return { risk: tool.risk };
}