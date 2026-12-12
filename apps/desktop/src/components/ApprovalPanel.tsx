import { useEffect, useState } from "react";
import type { PendingAction, RiskLevel } from "@agent-platform/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { summarizeArgs, toolLabel } from "@/lib/toolDisplay";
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
  /** allows=放行的 callId；always=本会话免审批的工具名。 */
  onDecide: (allows: string[], always: string[]) => void;
}

function riskVariant(risk: RiskLevel): "destructive" | "secondary" | "outline" {
  return risk === "high" ? "destructive" : risk === "medium" ? "secondary" : "outline";
}

/**
 * 审批抽屉：展示待审批的工具调用（复选框默认全选），批准/全部拒绝，可选本会话免审批。
 */
export function ApprovalPanel({ action, onDecide }: ApprovalPanelProps) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [alwaysIds, setAlwaysIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (action?.kind === "tool_approval") {
      setChecked(new Set(action.calls.map((c) => c.id)));
      setAlwaysIds(new Set());
    }
  }, [action]);

  const open = action?.kind === "tool_approval";
  const calls = open && "calls" in action! ? action.calls : [];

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

  // 批准时对「已放行且勾了免审批」的调用按其工具名去重，产出 always 列表。
  const collectAlways = () =>
    [
      ...new Set(calls.filter((c) => checked.has(c.id) && alwaysIds.has(c.id)).map((c) => c.name)),
    ];

  return (
    <Dialog open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>等待你的审批</DialogTitle>
          <DialogDescription>agent 请求调用以下工具，只放行勾选的项目，其余将被拒绝。</DialogDescription>
        </DialogHeader>
        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {calls.map((c) => (
            <label key={c.id} className="flex cursor-pointer items-start gap-2 rounded-md border p-2.5">
              <input
                type="checkbox"
                className="mt-1.5 size-3.5"
                checked={checked.has(c.id)}
                onChange={(e) => toggleChecked(c.id, e.target.checked)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-sm font-medium">{c.name}</span>
                  {toolLabel(c.name) !== c.name && (
                    <span className="text-[11px] text-muted-foreground">{toolLabel(c.name)}</span>
                  )}
                  <Badge variant={riskVariant(c.risk)}>{c.risk}</Badge>
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                  {summarizeArgs(JSON.stringify(c.args))}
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
                    {JSON.stringify(c.args, null, 2)}
                  </pre>
                </details>
                <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <input
                    type="checkbox"
                    className="size-3"
                    checked={alwaysIds.has(c.id)}
                    disabled={!checked.has(c.id)}
                    onChange={(e) => toggleAlways(c.id, e.target.checked)}
                  />
                  本会话内该工具不再询问
                </span>
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onDecide([], [])}>
            全部拒绝
          </Button>
          <Button onClick={() => onDecide([...checked], collectAlways())} disabled={checked.size === 0}>
            批准 {checked.size} 项
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
