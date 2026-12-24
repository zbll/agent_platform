import { describe, expect, test } from "bun:test";
import type { PendingToolCall } from "@agent-platform/shared";
import { buildApprovalSelection } from "@/lib/approvalDecision";

const call = (id: string, name: string, args: Record<string, unknown> = {}): PendingToolCall => ({
  id,
  name,
  args,
  risk: "medium",
});

describe("buildApprovalSelection", () => {
  test("拒绝/本次运行/始终允许 映射到 allows 与 alwaysRules", () => {
    const calls = [
      call("c1", "shell_run", { command: "git status -s" }),
      call("c2", "file_edit", { path: "a.ts" }),
      call("c3", "shell_run", { command: "rm -rf x" }),
    ];
    const sel = buildApprovalSelection(calls, {
      c1: "always",
      c2: "once",
      c3: "deny",
    });
    expect(sel.allows).toEqual(["c1", "c2"]);
    expect(sel.alwaysRules).toEqual([{ callId: "c1", rule: "Bash(git status:*)" }]);
    expect(sel.always).toEqual([]);
  });

  test("未列出的调用视为拒绝", () => {
    const calls = [call("c1", "shell_run", { command: "ls" }), call("c2", "write_memo")];
    const sel = buildApprovalSelection(calls, { c1: "once" });
    expect(sel.allows).toEqual(["c1"]);
  });

  test("批量勾选本会话免审批时记录工具名", () => {
    const calls = [call("c1", "write_memo"), call("c2", "write_memo")];
    const sel = buildApprovalSelection(calls, { c1: "once", c2: "once" }, new Set(["c1", "c2"]));
    expect(sel.allows).toEqual(["c1", "c2"]);
    expect(sel.always).toEqual(["write_memo"]);
  });

  test("批量免审批只对已放行的调用生效", () => {
    const calls = [call("c1", "write_memo")];
    const sel = buildApprovalSelection(calls, {}, new Set(["c1"]));
    expect(sel.allows).toEqual([]);
    expect(sel.always).toEqual([]);
  });
});
