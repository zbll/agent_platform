import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

interface ComposerProps {
  running: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  /** 输入框下方的附加区域（模型选择、上下文占用等）。 */
  footer?: ReactNode;
}

/**
 * 聊天输入区：Enter 发送 / Shift+Enter 换行，运行中切换为取消按钮。
 */
export function Composer({ running, onSend, onCancel, footer }: ComposerProps) {
  const [text, setText] = useState("");

  const send = () => {
    const value = text.trim();
    if (!value || running) return;
    onSend(value);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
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
          <Button onClick={send} disabled={!text.trim()} aria-label="发送">
            <Send />
            发送
          </Button>
        )}
      </div>
      {footer}
    </div>
  );
}
