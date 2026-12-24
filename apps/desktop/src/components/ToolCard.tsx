import { useEffect, useState } from "react";
import { ChevronRight, Loader2, Wrench } from "lucide-react";
import { DiffView } from "@/components/DiffView";
import { cn } from "@/lib/utils";
import {
  STATUS_TEXT,
  formatJson,
  toolLabel,
  type ToolStatus,
} from "@/lib/toolDisplay";

interface ToolCardProps {
  name: string;
  /** 一行摘要（优先展示可读文本，而不是整段 JSON）。 */
  summary: string;
  status: ToolStatus;
  /** 原始入参 JSON 字符串。 */
  input?: string;
  /** 原始输出文本（可能为 JSON）。 */
  output?: string;
  /** 运行中的事件只有截断摘要。 */
  live?: boolean;
  /** 工具开始执行的毫秒时间戳；运行中时在状态旁显示计时。 */
  startedAt?: number;
}

const STATUS_CLASS: Record<ToolStatus, string> = {
  running: "text-sky-600",
  success: "text-emerald-600",
  failed: "text-red-600",
  denied: "text-amber-600",
  answered: "text-muted-foreground",
  pending: "text-muted-foreground",
};

/**
 * 单行工具卡片：调用与结果合并为一行，展开后分别查看输入/输出原文。
 * 失败时默认展开，直接暴露错误信息。
 */
export function ToolCard({ name, summary, status, input, output, live, startedAt }: ToolCardProps) {
  const [open, setOpen] = useState(status === "failed");

  useEffect(() => {
    if (status === "failed") setOpen(true);
  }, [status]);

  const label = toolLabel(name);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group w-full rounded-md border bg-card text-xs"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
        <Wrench className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{label}</span>
        {label !== name && (
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground/70">{name}</span>
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
        <ToolStatusLabel status={status} startedAt={startedAt} />
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>

      <div className="space-y-2 border-t px-2.5 py-2">
        <ToolSection title="输入" text={input} empty="（无参数）" />
        <ToolSection title="输出" text={output} empty={live ? "运行中…" : "（无输出）"} />
        {live && (
          <p className="text-[10px] text-muted-foreground">
            运行中仅显示摘要，完成后可查看完整输出。
          </p>
        )}
      </div>
    </details>
  );
}

/**
 * 状态标签（工具卡片与工具组共用）。
 * 运行中时在状态左侧显示已执行时长，完成或失败后自动移除。
 */
export function ToolStatusLabel({ status, startedAt }: { status: ToolStatus; startedAt?: number }) {
  const elapsed = useElapsed(status === "running" ? startedAt : undefined);
  return (
    <span className={cn("flex shrink-0 items-center gap-1", STATUS_CLASS[status])}>
      {elapsed && <span className="tabular-nums text-muted-foreground">{elapsed}</span>}
      {status === "running" && <Loader2 className="size-3 animate-spin" />}
      {STATUS_TEXT[status]}
    </span>
  );
}

/** 运行中计时：每秒刷新；startedAt 为空（工具已完成）时不渲染。 */
function useElapsed(startedAt?: number): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return null;
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

function ToolSection({ title, text, empty }: { title: string; text?: string; empty: string }) {
  const diff = extractDiff(text);
  return (
    <section>
      <div className="mb-1 text-[10px] font-medium tracking-wide text-muted-foreground">{title}</div>
      {diff ? (
        <>
          {text?.slice(0, text.indexOf("--- a/")).trim() && (
            <p className="mb-1 text-[11px] text-muted-foreground">{text.slice(0, text.indexOf("--- a/")).trim()}</p>
          )}
          <DiffView diff={diff} />
        </>
      ) : text?.trim() ? (
        <pre className="max-h-64 overflow-auto rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
          {formatJson(text)}
        </pre>
      ) : (
        <p className="text-[11px] text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}

/** 输出文本里的 unified diff 片段（`file_edit` 结果以「已修改 …」开头，后接 diff）。 */
function extractDiff(text?: string): string | undefined {
  if (!text) return undefined;
  const idx = text.indexOf("--- a/");
  return idx >= 0 ? text.slice(idx) : undefined;
}
