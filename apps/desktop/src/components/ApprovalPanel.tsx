import { useEffect, useState } from "react";
import type { PendingAction, RiskLevel } from "@agent-platform/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  onDecide: (allows: string[]) => void;
}

function riskVariant(risk: RiskLevel): "destructive" | "secondary" | "outline" {
  return risk === "high" ? "destructive" : risk === "medium" ? "secondary" : "outline";
}

/** 审批抽屉：展示待审批的工具调用（复选框默认全选），批准/全部拒绝。 */
export function ApprovalPanel({ action, onDecide }: ApprovalPanelProps) {
  const [checked, setChecked] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (action?.kind === "tool_approval") {
      setChecked(new Set(action.calls.map((c) => c.id)));
    }
  }, [action]);

  const open = action?.kind === "tool_approval";
  const calls = open && "calls" in action! ? action.calls : [];

  const toggle = (id: string, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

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
                onChange={(e) => toggle(c.id, e.target.checked)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-sm font-medium">{c.name}</span>
                  <Badge variant={riskVariant(c.risk)}>{c.risk}</Badge>
                </span>
                <pre className="mt-1 overflow-x-auto rounded bg-muted p-1.5 text-[11px]">
                  {JSON.stringify(c.args, null, 2)}
                </pre>
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onDecide([])}>
            全部拒绝
          </Button>
          <Button onClick={() => onDecide([...checked])} disabled={checked.size === 0}>
            批准 {checked.size} 项
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}