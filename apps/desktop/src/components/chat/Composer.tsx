import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Loader2, Send, Sparkles, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 输入框最多自动增高到 15 行，超出后内部滚动。 */
const MAX_LINES = 15;

/** 一个斜杠命令：输入 `/` 后出现的联想候选。 */
interface SlashCommand {
  /** 完整命令文本（无参，选中等同于补全该字符串）。 */
  name: string;
  /** 命令用途，联想面板里的说明文案。 */
  description: string;
}

/**
 * 可用斜杠命令清单（输入 `/` 后联想提示）。
 * 新增命令只需在这里加一条；命令的真正处理在 useAgent 的 send 里（目前只有 `/compact`）。
 */
const SLASH_COMMANDS: SlashCommand[] = [
  { name: "/compact", description: "压缩上下文，保留最近若干条消息" },
];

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
  const [highlight, setHighlight] = useState(0);
  // 选中命令补齐后置为 true，关闭面板；用户再编辑（onChange）时复位重新唤起联想。
  const [picked, setPicked] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 是否处于斜杠命令联想的输入态：以「/」开头，且 `/` 之后只有一段不含空格/斜杠的词。
  // 返回 `/` 之后已输入的部分（空串表示刚输入 `/`，展示全部候选）；不符合则返回 null。
  const slashToken = useMemo(() => {
    const t = text;
    if (!t.startsWith("/")) return null;
    const query = t.slice(1);
    if (query === "") return "";
    return /^[^\s/]*$/.test(query) ? query : null;
  }, [text]);

  // 按已输入内容过滤候选；空查询时展示全部。
  const matches = useMemo(() => {
    if (slashToken === null) return [];
    return SLASH_COMMANDS.filter((c) => c.name.startsWith(`/${slashToken}`));
  }, [slashToken]);
  const showSuggest = !picked && slashToken !== null && matches.length > 0;

  // 过滤条件变化时重置高亮，避免越界。
  // biome-ignore lint/correctness/useExhaustiveDependencies: slashToken 只作"重置高亮"的触发器
  useEffect(() => {
    setHighlight(0);
  }, [slashToken]);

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
    setPicked(false);
    textareaRef.current?.focus();
  };

  /** 选中某条命令：把命令补全进输入框，关闭面板，交由用户继续确认（Enter 发送）。 */
  const pick = (name: string) => {
    setText(name);
    setPicked(true);
    setHighlight(0);
    textareaRef.current?.focus();
  };

  /** 用户手动编辑：清除"已选中"状态，让联想随新内容重新唤起。 */
  const onChangeText = (value: string) => {
    if (picked) setPicked(false);
    setText(value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showSuggest) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlight((h) => (h + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlight((h) => (h - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        // 联想面板打开时，Enter 优先选中当前高亮命令。
        e.preventDefault();
        pick(matches[highlight].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setHighlight(0);
        return;
      }
    }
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
      <div className="relative">
        {/* 斜杠命令联想：输入 `/` 后列候选，↑/↓ 移动、Enter 选中、Esc 关闭。 */}
        {showSuggest && (
          <div className="absolute bottom-full left-0 z-20 mb-1 w-64 overflow-hidden rounded-lg border bg-popover text-sm text-popover-foreground shadow-md">
            {matches.map((c, i) => (
              <button
                key={c.name}
                type="button"
                onMouseDown={(e) => {
                  // 阻止 textarea 失焦，鼠标点击也能选中。
                  e.preventDefault();
                  pick(c.name);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-2 text-left",
                  i === highlight ? "bg-muted" : "hover:bg-muted/50",
                )}
              >
                <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="font-mono text-xs font-medium">{c.name}</span>
                <span className="truncate text-xs text-muted-foreground">{c.description}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-input bg-background px-2 py-1.5 shadow-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30 dark:bg-input/30">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => onChangeText(e.target.value)}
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
      </div>
      {footer}
    </div>
  );
}
