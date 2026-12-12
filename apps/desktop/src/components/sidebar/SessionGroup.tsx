import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

/**
 * 可折叠的分组外壳（置顶 / 各工作区共用）。
 */
export function SessionGroup(props: {
  label: string;
  title?: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { label, title, count, collapsed, onToggle, children } = props;
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        title={title}
        className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-[11px] font-medium tracking-wide text-muted-foreground hover:text-foreground"
      >
        {collapsed ? <ChevronRight className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums">{count}</span>
      </button>
      {!collapsed && <div className="space-y-0.5">{children}</div>}
    </div>
  );
}
