import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, GitBranch, Pencil, RotateCcw, Scissors } from "lucide-react";
import { cn } from "@/lib/utils";
import type { UiMessage } from "@/hooks/useAgent";
import { formatFullTime, formatRelativeTime } from "@/lib/time";
import { Markdown } from "@/components/Markdown";
import { ToolCard } from "@/components/ToolCard";

/**
 * 消息渲染：user 右气泡 / assistant 左文本（Markdown）/ 未配对的工具结果折叠卡片。
 *
 * @param now 当前时间戳（由会话视图定时刷新，让「N 分钟前」保持准确）。
 * @param live 运行中的中间输出；不显示时间与操作，只有整轮结束后的最终答复才带。
 * @param messageIndex 该消息在权威消息列表里的下标（分支/回放/编辑用）。
 * @param copyText agent 最终回复要复制的整轮文本（多轮输出以换行分隔）。
 * @param busy 会话正在运行或等待审批时禁用会改写上下文的操作。
 */
export function MessageView({
  message,
  now,
  live,
  messageIndex,
  copyText,
  busy,
  onBranch,
  onReplay,
  onEdit,
}: {
  message: UiMessage;
  now?: number;
  live?: boolean;
  messageIndex?: number;
  copyText?: string;
  busy?: boolean;
  onBranch?: (indexInclusive: number) => void;
  onReplay?: (index: number) => void;
  onEdit?: (index: number, content: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (editing) editRef.current?.focus();
  }, [editing]);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  if (message.role === "system") {
    return (
      <div className="flex justify-center py-1">
        <div className="flex items-center gap-1.5 rounded-full border bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
          <Scissors className="size-3" />
          {message.content}
        </div>
      </div>
    );
  }

  if (message.role === "tool") {
    return (
      <ToolCard
        name="工具结果"
        summary="未匹配到对应调用"
        status="pending"
        output={message.content}
      />
    );
  }

  const isUser = message.role === "user";
  const content = message.content.trim();
  // 只发工具调用、没有正文的 assistant 消息不画空气泡。
  if (!isUser && !content) return null;

  // 只给用户消息与 agent 的最终答复（没有 tool_calls）显示时间与操作；
  // 运行中的中间文本（live）不显示，等整轮完成后的权威消息再标记。
  const showTime = !live && (isUser || !message.toolCalls?.length);
  const time = showTime ? formatRelativeTime(message.ts, now) : null;
  // 历史消息才可操作；运行中的临时文本没有稳定下标。
  const actions = showTime && !live && messageIndex !== undefined;
  const textToCopy = isUser ? content : (copyText ?? message.content);

  const handleCopy = async () => {
    if (!(await writeClipboard(textToCopy))) return;
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  };

  const startEdit = () => {
    setDraft(message.content);
    setEditing(true);
  };

  const saveEdit = () => {
    const next = draft.trim();
    if (!next || busy || messageIndex === undefined) return;
    setEditing(false);
    onEdit?.(messageIndex, next);
  };

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "group/message flex flex-col",
          isUser ? "max-w-[75%] items-end" : "max-w-[85%] items-start",
        )}
      >
        {isUser ? (
          editing ? (
            <div className="w-full min-w-[280px] space-y-1.5 rounded-lg border bg-card p-2 text-sm">
              <textarea
                ref={editRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setEditing(false);
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEdit();
                }}
                rows={Math.min(8, Math.max(2, draft.split("\n").length))}
                className="w-full resize-y bg-transparent text-foreground outline-none"
              />
              <div className="flex justify-end gap-1">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={saveEdit}
                  disabled={!draft.trim() || busy}
                  className="rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  保存并重新生成
                </button>
              </div>
            </div>
          ) : (
            <div className="whitespace-pre-wrap break-words rounded-lg bg-primary px-3.5 py-2 text-sm text-primary-foreground">
              {content}
            </div>
          )
        ) : (
          <div className="min-w-0 text-sm">
            <Markdown text={message.content} />
          </div>
        )}

        {time && (
          <div className="mt-0.5 flex items-center gap-1 px-1 text-[10px] text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100">
            {!isUser && (
              <>
                <ActionButton title={copied ? "已复制" : "复制"} onClick={handleCopy}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </ActionButton>
                {actions && (
                  <ActionButton
                    title="从此处新建分支"
                    onClick={() => onBranch?.(messageIndex)}
                    disabled={busy}
                  >
                    <GitBranch className="size-3.5" />
                  </ActionButton>
                )}
              </>
            )}
            <span title={formatFullTime(message.ts)}>{time}</span>
            {isUser && actions && (
              <>
                <ActionButton
                  title="从此处新建分支"
                  onClick={() => onBranch?.(messageIndex)}
                  disabled={busy}
                >
                  <GitBranch className="size-3.5" />
                </ActionButton>
                <ActionButton
                  title="回放：移除该消息之后的对话并重新生成"
                  onClick={() => onReplay?.(messageIndex)}
                  disabled={busy}
                >
                  <RotateCcw className="size-3.5" />
                </ActionButton>
                <ActionButton title="编辑并重新生成" onClick={startEdit} disabled={busy}>
                  <Pencil className="size-3.5" />
                </ActionButton>
                <ActionButton title={copied ? "已复制" : "复制"} onClick={handleCopy}>
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </ActionButton>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 写入剪贴板：优先 Clipboard API，失败时回退到隐藏 textarea 的 execCommand
 * （部分 WebView / 无权限的浏览器环境只支持后者）。
 */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 继续尝试回退方案
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function ActionButton({
  title,
  disabled,
  onClick,
  children,
}: {
  title: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className="rounded p-0.5 text-muted-foreground/70 transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}
