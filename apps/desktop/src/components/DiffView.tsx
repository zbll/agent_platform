import { cn } from "@/lib/utils";
import { classifyDiffLine } from "@/lib/toolDisplay";

interface DiffViewProps {
  /** unified diff 文本（`--- a/` / `+++ b/` / `@@` / `+` / `-` 行）。 */
  diff: string;
  /** 额外样式（审批卡片与工具卡片可各配最大高度）。 */
  className?: string;
}

const LINE_CLASS: Record<ReturnType<typeof classifyDiffLine>, string> = {
  add: "bg-emerald-500/10 text-emerald-700",
  del: "bg-red-500/10 text-red-700",
  hunk: "text-sky-600",
  meta: "font-semibold text-muted-foreground",
  ctx: "text-muted-foreground",
};

/**
 * unified diff 预览：逐行着色（+ 绿底、- 红底、@@ 蓝），不做语法高亮。
 */
export function DiffView({ diff, className }: DiffViewProps) {
  const lines = diff.replace(/\n$/, "").split("\n");
  return (
    <div
      className={cn(
        "max-h-64 overflow-auto rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed",
        className,
      )}
    >
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: diff 行无稳定 id，按位置渲染即可
        <div key={`${i}-${line}`} className={cn("px-1 whitespace-pre", LINE_CLASS[classifyDiffLine(line)])}>
          {line || " "}
        </div>
      ))}
    </div>
  );
}
