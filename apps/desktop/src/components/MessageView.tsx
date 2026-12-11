import { cn } from "@/lib/utils";
import type { UiMessage } from "@/hooks/useAgent";

/** 单条消息渲染：user 右气泡 / assistant 左气泡 / tool 居中标签（mock 回填的工具结果）。 */
export function MessageView({ message }: { message: UiMessage }) {
  if (message.role === "tool") {
    return (
      <div className="flex justify-center">
        <div className="max-w-[80%] break-all rounded-md border bg-muted/50 px-3 py-1.5 font-mono text-xs text-muted-foreground">
          {message.content}
        </div>
      </div>
    );
  }
  const isUser = message.role === "user";
  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[75%] whitespace-pre-wrap rounded-lg px-3.5 py-2 text-sm",
          isUser ? "bg-primary text-primary-foreground" : "border bg-card",
        )}
      >
        {message.content || <span className="text-muted-foreground">…</span>}
      </div>
    </div>
  );
}