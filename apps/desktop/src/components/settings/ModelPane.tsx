import { Plus, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ProfileRow } from "./types";

/**
 * 模型面板：配置档列表（当前生效标记 / 设为生效 / 设置）+ 新建。
 */
export function ModelPane(props: {
  profiles: ProfileRow[];
  activeName: string | null;
  busy: boolean;
  onActivate: (name: string) => void;
  onEdit: (index: number) => void;
  onNew: () => void;
}) {
  const { profiles, activeName, busy, onActivate, onEdit, onNew } = props;
  return (
    <div className="space-y-2">
      {profiles.map((p, i) => {
        const isActive = p.name === activeName;
        return (
          <div
            key={p.name}
            className={cn(
              "flex items-center gap-2 rounded-md border p-2.5",
              isActive && "border-primary/50 bg-accent/40",
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 truncate text-sm font-medium" title={p.name}>
                  {p.name}
                </span>
                {isActive && <Badge className="shrink-0">当前生效</Badge>}
              </div>
              <div
                className="truncate text-[11px] text-muted-foreground"
                title={`${p.provider} · ${p.model}${p.baseUrl ? ` · ${p.baseUrl}` : ""}`}
              >
                {p.provider} · {p.model}
                {p.baseUrl ? ` · ${p.baseUrl}` : ""}
              </div>
            </div>
            {!isActive && (
              <Button size="sm" variant="outline" onClick={() => onActivate(p.name)} disabled={busy}>
                设为生效
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="secondary"
              onClick={() => onEdit(i)}
              disabled={busy}
              aria-label="设置"
              title="设置"
            >
              <Pencil />
            </Button>
          </div>
        );
      })}
      <Button variant="outline" size="sm" onClick={onNew} disabled={busy}>
        <Plus />
        新建配置
      </Button>
    </div>
  );
}
