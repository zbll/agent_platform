import type { ContextStats } from "@agent-platform/shared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const COLORS: Record<string, string> = {
  messages: "bg-indigo-500",
  tools: "bg-sky-500",
  system: "bg-emerald-500",
};

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/**
 * 模型下拉框右侧的上下文占用：圆环百分比 + 点开看分类明细。
 */
export function ContextMeter({ stats, onRefresh }: { stats: ContextStats | null; onRefresh: () => void }) {
  const percent = stats ? Math.max(0, Math.min(100, stats.percent)) : 0;
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;

  return (
    <Popover onOpenChange={(open) => open && onRefresh()}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="上下文占用"
          title="查看上下文占用"
          className="flex h-6 items-center gap-1 rounded border border-input bg-background px-1.5 text-[11px] text-muted-foreground outline-none hover:text-foreground"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" className="-rotate-90" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="2.5"
            />
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - percent / 100)}
              strokeLinecap="round"
            />
          </svg>
          {stats ? `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%` : "—"}
        </button>
      </PopoverTrigger>

      <PopoverContent align="end" className="w-80">
        {stats ? (
          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-medium">上下文占用</span>
              <span className="text-xs text-muted-foreground">
                {fmtTokens(stats.usedTokens)} / {fmtTokens(stats.contextWindow)} tokens
              </span>
            </div>

            <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
              {stats.categories.map((c) => (
                <div
                  key={c.key}
                  className={cn("h-full", COLORS[c.key])}
                  style={{ width: `${c.percent}%` }}
                  title={`${c.label} ${c.percent}%`}
                />
              ))}
            </div>

            <div className="space-y-1.5">
              {stats.categories.map((c) => (
                <div key={c.key} className="flex items-center gap-2 text-xs">
                  <span className={cn("size-2 shrink-0 rounded-full", COLORS[c.key])} />
                  <span className="flex-1">{c.label}</span>
                  <span className="tabular-nums text-muted-foreground">{fmtTokens(c.tokens)}</span>
                  <span className="w-12 text-right tabular-nums">{c.percent}%</span>
                </div>
              ))}
              <div className="flex items-center gap-2 border-t pt-1.5 text-xs text-muted-foreground">
                <span className="size-2 shrink-0 rounded-full bg-muted" />
                <span className="flex-1">剩余</span>
                <span className="w-12 text-right tabular-nums">{(100 - percent).toFixed(1)}%</span>
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px] text-muted-foreground">
              <span>模型：{stats.model}</span>
              <span>按 cl100k 估算</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">暂无上下文数据，先选一个会话。</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
