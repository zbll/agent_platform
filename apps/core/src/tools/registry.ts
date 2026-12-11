import { type ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { RiskLevel, ToolInfo } from "@agent-platform/shared";

/**
 * 工具注册表。工具 = 元信息(名称/描述/schema/风险等级) + 执行函数。
 * 工具声明 self-contained 的风险等级与沙箱约束，审批/执行都从这里读。
 */

export interface ToolContext {
  /** 当前会话工作区目录。 */
  workspace?: string;
}

export interface RegisteredTool {
  name: string;
  description: string;
  /** 参数 zod schema（也用于生成给模型 bindTools 的 JSON Schema）。 */
  schema: ZodTypeAny;
  risk: RiskLevel;
  run: (args: unknown, ctx: ToolContext) => Promise<string | object>;
}

const registry = new Map<string, RegisteredTool>();

export function registerTool(tool: RegisteredTool): void {
  if (registry.has(tool.name)) {
    throw new Error(`工具重复注册: ${tool.name}`);
  }
  registry.set(tool.name, tool);
}

export function getTool(name: string): RegisteredTool | undefined {
  return registry.get(name);
}

export function listTools(): RegisteredTool[] {
  return [...registry.values()];
}

export function listToolInfo(): ToolInfo[] {
  return listTools().map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.schema) as unknown as Record<string, unknown>,
    risk: t.risk,
  }));
}

/**
 * 审批判定：骨架阶段直接采用工具声明的风险等级；
 * 参数级策略（如写工作区敏感路径、超时限制）在 M2 接入。
 */
export function evaluateToolCall(
  tool: RegisteredTool,
  _args: unknown,
  _ctx: ToolContext,
): { risk: RiskLevel; reason?: string } {
  return { risk: tool.risk };
}