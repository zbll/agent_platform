import { Plus, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { McpRow } from "./types";

function statusBadge(r: McpRow) {
  if (!r.enabled) return <Badge variant="outline">已停用</Badge>;
  if (r.status === "connected") return <Badge variant="secondary">已连接 · {r.tools} 工具</Badge>;
  if (r.status === "error") return <Badge variant="destructive">连接失败</Badge>;
  return <Badge variant="outline">未知</Badge>;
}

/**
 * MCP 面板：服务卡片（状态 / 启用停用 / 编辑）+ 添加。
 */
export function McpPane(props: {
  rows: McpRow[];
  busy: boolean;
  onToggle: (key: string) => void;
  onEdit: (key: string) => void;
  onAdd: () => void;
}) {
  const { rows, busy, onToggle, onEdit, onAdd } = props;
  return (
    <div className="space-y-2">
      {rows.length === 0 && (
        <p className="text-[11px] text-muted-foreground">尚未配置 MCP 服务，点「添加服务」。</p>
      )}
      {rows.map((r) => (
        <div key={r.key} className={cn("space-y-1.5 rounded-md border p-2.5", !r.enabled && "opacity-70")}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-sm font-medium" title={r.name}>
              {r.name}
            </span>
            <span className="shrink-0">{statusBadge(r)}</span>
            {r.source === "project" && <Badge variant="outline">项目</Badge>}
            <div className="flex shrink-0 items-center gap-1">
              <Button size="sm" variant="outline" onClick={() => onToggle(r.key)} disabled={busy}>
                {r.enabled ? "停用" : "启用"}
              </Button>
              <Button
                size="icon-sm"
                variant="secondary"
                onClick={() => onEdit(r.key)}
                disabled={busy}
                aria-label="编辑"
                title="编辑"
              >
                <Pencil />
              </Button>
            </div>
          </div>
          <div
            className="truncate text-[11px] text-muted-foreground"
            title={r.type === "stdio" ? `${r.command} ${r.args}`.trim() : r.url}
          >
            {r.type === "stdio" ? `${r.command} ${r.args}`.trim() : `${r.type.toUpperCase()} ${r.url}`}
          </div>
          {r.enabled && r.status === "error" && <p className="text-[11px] text-red-600">{r.error}</p>}
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={onAdd} disabled={busy}>
        <Plus />
        添加服务
      </Button>
    </div>
  );
}
