import { useEffect, useMemo, useState } from "react";
import type { PendingAction, PendingToolCall, RiskLevel } from "@agent-platform/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DiffView } from "@/components/DiffView";
import {
  buildApprovalSelection,
  type CallChoice,
} from "@/lib/approvalDecision";
import { isRuleTool, rulePreview, summarizeArgs, toolLabel } from "@/lib/toolDisplay";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface ApprovalPanelProps {
  action: PendingAction | null;
  /** allows=放行的 callId；always=本会话免审批的工具名；alwaysRules=写入工作区权限文件的规则。 */
  onDecide: (
    allows: string[],
    always: string[],
    alwaysRules: { callId: string; rule: string }[],
  ) => void;
}

function riskVariant(risk: RiskLevel): "destructive" | "secondary" | "outline" {
  return risk === "high" ? "destructive" : risk === "medium" ? "secondary" : "outline";
}

/**
 * 审批抽屉：
 * - 规则型调用（shell_run / file_edit / git 写操作）逐个给「拒绝 / 本次运行 / 始终允许」三选项，
 *   并展示命令全文或 unified diff 预览；
 * - 其他工具保持批量 checkbox（默认全选）+「批准 N 项」+「本会话免审批」。
 * 两类选择全部确定后一次提交。
 */
export function ApprovalPanel({ action, onDecide }: ApprovalPanelProps) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [alwaysIds, setAlwaysIds] = useState<Set<string>>(new Set());
  const [choices, setChoices] = useState<Record<string, CallChoice>>({});

  useEffect(() => {
    if (action?.kind === "tool_approval") {
      setChecked(new Set(action.calls.filter((c) => !isRuleTool(c.name)).map((c) => c.id)));
      setAlwaysIds(new Set());
      setChoices({});
    }
  }, [action]);

  const open = action?.kind === "tool_approval";
  const calls = useMemo(
    () => (open && action && "calls" in action ? action.calls : []),
    [open, action],
  );
  const ruleCalls = calls.filter((c) => isRuleTool(c.name));
  const batchCalls = calls.filter((c) => !isRuleTool(c.name));

  const toggleChecked = (id: string, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const toggleAlways = (id: string, on: boolean) =>
    setAlwaysIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  /** 规则型调用的选择合并进统一决策。 */
  const merged = (): Parameters<ApprovalPanelProps["onDecide"]> => {
    const batchChoices: Record<string, CallChoice> = {};
    for (const c of batchCalls) batchChoices[c.id] = checked.has(c.id) ? "once" : "deny";
    const mergedChoices = { ...batchChoices, ...choices };
    const batchAlways = new Set([...alwaysIds].filter((id) => checked.has(id)));
    const sel = buildApprovalSelection(calls, mergedChoices, batchAlways);
    return [sel.allows, sel.always, sel.alwaysRules];
  };

  const batchCount = batchCalls.filter((c) => checked.has(c.id)).length;
  const approvedCount =
    ruleCalls.filter((c) => choices[c.id] && choices[c.id] !== "deny").length + batchCount;
  const total = ruleCalls.length + batchCalls.length;

  return (
    <Dialog open={open}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>等待你的审批</DialogTitle>
          <DialogDescription>
            agent 请求调用以下工具；规则型调用逐个选择「拒绝 / 本次运行 / 始终允许」，「始终允许」会把规则写入工作区
            .agent/settings.local.json。
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[65vh] space-y-2 overflow-y-auto pr-1">
          {calls.map((c) =>
            isRuleTool(c.name) ? (
              <RuleCallCard
                key={c.id}
                call={c}
                choice={choices[c.id]}
                onChoose={(ch) => setChoices((prev) => ({ ...prev, [c.id]: ch }))}
              />
            ) : (
              <BatchCallCard
                key={c.id}
                call={c}
                checked={checked.has(c.id)}
                always={alwaysIds.has(c.id)}
                onToggleChecked={(on) => toggleChecked(c.id, on)}
                onToggleAlways={(on) => toggleAlways(c.id, on)}
              />
            ),
          )}
        </div>
        {total > 1 && (
          <p className="text-[11px] text-muted-foreground">
            未选择放行的调用一律视为拒绝。
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onDecide([], [], [])}>
            全部拒绝
          </Button>
          <Button onClick={() => onDecide(...merged())} disabled={approvedCount === 0}>
            批准 {approvedCount} 项
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 规则型调用卡片：命令/diff 预览 + 拒绝/本次运行/始终允许三选项。 */
function RuleCallCard({
  call,
  choice,
  onChoose,
}: {
  call: PendingToolCall;
  choice?: CallChoice;
  onChoose: (choice: CallChoice) => void;
}) {
  const rule = rulePreview(call.name, call.args);
  const command = typeof call.args.command === "string" ? call.args.command : undefined;
  return (
    <div className="rounded-md border p-2.5">
      <div className="flex items-center gap-2">
        <span className="font-mono text-sm font-medium">{call.name}</span>
        {toolLabel(call.name) !== call.name && (
          <span className="text-[11px] text-muted-foreground">{toolLabel(call.name)}</span>
        )}
        <Badge variant={riskVariant(call.risk)}>{call.risk}</Badge>
      </div>
      {call.reason && <p className="mt-1 text-[11px] text-amber-600">{call.reason}</p>}
      {command && (
        <pre className="mt-1.5 max-h-32 overflow-auto rounded bg-muted p-1.5 font-mono text-[11px] whitespace-pre-wrap">
          {command}
        </pre>
      )}
      {call.diff && <DiffView diff={call.diff} className="mt-1.5" />}
      {!command && !call.diff && (
        <details className="mt-1">
          <summary className="w-fit cursor-pointer text-[11px] text-muted-foreground select-none hover:text-foreground">
            查看参数
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-1.5 text-[11px]">
            {JSON.stringify(call.args, null, 2)}
          </pre>
        </details>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant={choice === "deny" ? "destructive" : "outline"}
          onClick={() => onChoose("deny")}
        >
          拒绝
        </Button>
        <Button size="sm" variant={choice === "once" ? "default" : "outline"} onClick={() => onChoose("once")}>
          本次运行
        </Button>
        <Button
          size="sm"
          variant={choice === "always" ? "default" : "outline"}
          onClick={() => onChoose("always")}
          title={`写入规则：${rule}`}
        >
          始终允许（{rule}）
        </Button>
      </div>
    </div>
  );
}

/** 批量型调用卡片：保持原有 checkbox 体验。 */
function BatchCallCard({
  call,
  checked,
  always,
  onToggleChecked,
  onToggleAlways,
}: {
  call: PendingToolCall;
  checked: boolean;
  always: boolean;
  onToggleChecked: (on: boolean) => void;
  onToggleAlways: (on: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-md border p-2.5">
      <input
        type="checkbox"
        className="mt-1.5 size-3.5"
        checked={checked}
        onChange={(e) => onToggleChecked(e.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="font-mono text-sm font-medium">{call.name}</span>
          {toolLabel(call.name) !== call.name && (
            <span className="text-[11px] text-muted-foreground">{toolLabel(call.name)}</span>
          )}
          <Badge variant={riskVariant(call.risk)}>{call.risk}</Badge>
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {summarizeArgs(JSON.stringify(call.args))}
        </span>
        <details
          className="mt-1"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <summary className="w-fit cursor-pointer text-[11px] text-muted-foreground select-none hover:text-foreground">
            查看参数
          </summary>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-muted p-1.5 text-[11px]">
            {JSON.stringify(call.args, null, 2)}
          </pre>
        </details>
        <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <input
            type="checkbox"
            className="size-3"
            checked={always}
            disabled={!checked}
            onChange={(e) => onToggleAlways(e.target.checked)}
          />
          本会话内该工具不再询问
        </span>
      </span>
    </label>
  );
}
