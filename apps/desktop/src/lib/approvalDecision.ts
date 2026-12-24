// 审批决策组装：把「规则型」调用（三选项）与「批量型」调用（checkbox）的选择
// 合并成一次 run.resume 的 tool_approval 决策。纯函数，便于单测。

import type { PendingToolCall } from "@agent-platform/shared";
import { rulePreview } from "./toolDisplay";

/** 单个调用的审批选择：拒绝 / 本次运行 / 始终允许。 */
export type CallChoice = "deny" | "once" | "always";

export interface ApprovalSelection {
  allows: string[];
  /** 本会话免审批的工具名（批量型勾选「本会话不再询问」）。 */
  always: string[];
  /** 写入工作区权限文件的规则（「始终允许」）。 */
  alwaysRules: { callId: string; rule: string }[];
}

/**
 * 由各调用的选择组装 ApprovalDecision。
 *
 * @param calls 待审批调用列表。
 * @param choices callId → 选择（未列出的视为拒绝）。
 * @param batchAlways 批量型调用里勾选了「本会话内该工具不再询问」的 callId。
 * @returns 可直接发给 run.resume 的决策字段。
 */
export function buildApprovalSelection(
  calls: PendingToolCall[],
  choices: Record<string, CallChoice>,
  batchAlways: Set<string> = new Set(),
): ApprovalSelection {
  const allows: string[] = [];
  const always = new Set<string>();
  const alwaysRules: { callId: string; rule: string }[] = [];
  for (const c of calls) {
    const choice = choices[c.id] ?? "deny";
    if (choice === "deny") continue;
    allows.push(c.id);
    if (choice === "always") {
      alwaysRules.push({ callId: c.id, rule: rulePreview(c.name, c.args) });
    } else if (batchAlways.has(c.id)) {
      always.add(c.name);
    }
  }
  return { allows, always: [...always], alwaysRules };
}
