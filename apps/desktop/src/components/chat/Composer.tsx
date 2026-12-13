import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Loader2, Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";

/** 输入框最多自动增高到 15 行，超出后内部滚动。 */
const MAX_LINES = 15;

interface ComposerProps {
  running: boolean;
  /** 正在压缩上下文（`/compact`）：禁用输入并显示进度。 */
  busy?: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  /** 输入框下方的附加区域（模型选择、上下文占用等）。 */
  footer?: ReactNode;
}

/**
 * 聊天输入区：Enter 发送 / Shift+Enter 换行。
 *
 * 输入框从一行起随内容增高，最多 15 行；发送按钮是内嵌在右下角的图标按钮，
 * 高度与一行文本一致，因此单行时垂直居中、多行时贴在右下角。
 * agent 运行中按钮切换为终止。
 */
export function Composer({ running, busy = false, onSend, onCancel, footer }: ComposerProps) {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 根据内容重算高度；超过 15 行后固定高度并显示滚动条。
  // biome-ignore lint/correctness/useExhaustiveDependencies: text 变化后 DOM 值才更新，需要重新测量
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 24;
    const maxHeight = lineHeight * MAX_LINES;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || running || busy) return;
    onSend(value);
    setText("");
    textareaRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const stop = () => {
    onCancel();
    textareaRef.current?.focus();
  };

  return (
    <div className="border-t p-3">
      <div className="flex items-end gap-2 rounded-xl border border-input bg-background px-2 py-1.5 shadow-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30 dark:bg-input/30">
        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={running || busy}
          placeholder={busy ? "正在压缩上下文…" : "输入消息，Enter 发送 / Shift+Enter 换行"}
          className="min-h-6 min-w-0 flex-1 resize-none bg-transparent px-1 py-0 text-sm leading-6 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
        />
        {busy ? (
          <Loader2 className="mx-1 size-3.5 animate-spin text-muted-foreground" />
        ) : running ? (
          <Button
            size="icon-xs"
            variant="secondary"
            className="rounded-full"
            onClick={stop}
            aria-label="停止生成"
            title="停止生成"
          >
            <Square className="size-3 fill-current" />
          </Button>
        ) : (
          <Button
            size="icon-xs"
            className="rounded-full"
            onClick={send}
            disabled={!text.trim()}
            aria-label="发送"
            title="发送（Enter）"
          >
            <Send className="size-3.5" />
          </Button>
        )}
      </div>
      {footer}
    </div>
  );
}
