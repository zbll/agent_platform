import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { PendingAction, ProviderProfile } from "@agent-platform/shared";
import { Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageView } from "@/components/MessageView";
import { ToolLog } from "@/components/ToolLog";
import { ApprovalPanel } from "@/components/ApprovalPanel";
import { AskPanel } from "@/components/AskPanel";
import type { UiMessage, ToolLogEntry } from "@/hooks/useAgent";

interface ChatAreaProps {
  activeId: string | null;
  messages: UiMessage[];
  liveText: string;
  tools: ToolLogEntry[];
  pendingAction: PendingAction | null;
  running: boolean;
  error: string | null;
  onSend: (text: string) => void;
  onCancel: () => void;
  onDecide: (allows: string[], always: string[]) => void;
  onAnswer: (text: string) => void;
  /** 可切换的模型配置档（输入框右下角快速切换）。 */
  profiles: ProviderProfile[];
  activeProfile: string | null;
  onSwitchProfile: (name: string) => void;
}

/** 主聊天区：消息列表 + 流式打字 + 工具日志 + 输入框 + 审批/澄清抽屉。 */
export function ChatArea(props: ChatAreaProps) {
  const {
    activeId,
    messages,
    liveText,
    tools,
    pendingAction,
    running,
    error,
    onSend,
    onCancel,
    onDecide,
    onAnswer,
    profiles,
    activeProfile,
    onSwitchProfile,
  } = props;
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // 新内容/流式追加时滚动到底部
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, liveText, tools]);

  const handleSend = () => {
    const t = text.trim();
    if (!t || running || !activeId) return;
    onSend(t);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  if (!activeId) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        <p className="max-w-xs text-center">
          选一个会话继续，或点左侧「新建」开始新对话。<br />
          （先确保 core 已在运行：<code className="rounded bg-muted px-1">bun run core</code>）
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.map((m) => (
          <MessageView key={m.id} message={m} />
        ))}
        {liveText && (
          <div className="flex justify-start">
            <div className="max-w-[75%] whitespace-pre-wrap rounded-lg border bg-card px-3.5 py-2 text-sm">
              {liveText}
              <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/70 align-middle" />
            </div>
          </div>
        )}
        <ToolLog entries={tools} />
        {running && <p className="text-center text-xs text-muted-foreground">运行中…</p>}
      </div>

      {error && (
        <div className="border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">{error}</div>
      )}

      <div className="border-t p-3">
        <div className="flex items-end gap-2">
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={running}
            placeholder="输入消息，Enter 发送 / Shift+Enter 换行"
          />
          {running ? (
            <Button variant="outline" onClick={onCancel} aria-label="取消运行">
              <Square />
              取消
            </Button>
          ) : (
            <Button onClick={handleSend} disabled={!text.trim()} aria-label="发送">
              <Send />
              发送
            </Button>
          )}
        </div>
        {profiles.length > 0 && (
          <div className="mt-1.5 flex justify-end">
            <select
              value={activeProfile ?? ""}
              onChange={(e) => onSwitchProfile(e.target.value)}
              disabled={running}
              aria-label="切换模型"
              title="切换模型配置档"
              className="h-6 rounded border border-input bg-background px-1.5 text-[11px] text-muted-foreground outline-none hover:text-foreground disabled:opacity-50"
            >
              {profiles.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} · {p.model}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <ApprovalPanel action={pendingAction} onDecide={onDecide} />
      <AskPanel action={pendingAction} onAnswer={onAnswer} />
    </div>
  );
}