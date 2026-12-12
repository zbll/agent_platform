import { cn } from "@/lib/utils";
import type { UiMessage } from "@/hooks/useAgent";
import { Markdown } from "@/components/Markdown";
import { ToolCard } from "@/components/ToolCard";

/** 消息渲染：user 右气泡（纯文本）/ assistant 左气泡（Markdown）/ 未配对的工具结果折叠卡片。 */
export function MessageView({ message }: { message: UiMessage }) {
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

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      {isUser ? (
        <div className="max-w-[75%] whitespace-pre-wrap break-words rounded-lg bg-primary px-3.5 py-2 text-sm text-primary-foreground">
          {content}
        </div>
      ) : (
        // agent 输出直接铺在消息流里，不用卡片包裹。
        <div className="min-w-0 max-w-[85%] text-sm">
          <Markdown text={message.content} />
        </div>
      )}
    </div>
  );
}
