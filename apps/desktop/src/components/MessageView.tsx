import { cn } from "@/lib/utils";
import type { UiMessage } from "@/hooks/useAgent";
import { formatFullTime, formatRelativeTime } from "@/lib/time";
import { Markdown } from "@/components/Markdown";
import { ToolCard } from "@/components/ToolCard";

/**
 * 消息渲染：user 右气泡 / assistant 左文本（Markdown）/ 未配对的工具结果折叠卡片。
 *
 * @param now 当前时间戳（由会话视图定时刷新，让「N 分钟前」保持准确）。
 */
export function MessageView({ message, now }: { message: UiMessage; now?: number }) {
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

  // 只给用户消息与 agent 的最终答复（没有 tool_calls）显示时间；
  // 中间的多个工具调用/分步输出不算一次对话。
  const showTime = isUser || !message.toolCalls?.length;
  const time = showTime ? formatRelativeTime(message.ts, now) : null;

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "flex flex-col",
          isUser ? "max-w-[75%] items-end" : "max-w-[85%] items-start",
        )}
      >
        {isUser ? (
          <div className="whitespace-pre-wrap break-words rounded-lg bg-primary px-3.5 py-2 text-sm text-primary-foreground">
            {content}
          </div>
        ) : (
          <div className="min-w-0 text-sm">
            <Markdown text={message.content} />
          </div>
        )}
        {time && (
          <span className="mt-0.5 px-1 text-[10px] text-muted-foreground" title={formatFullTime(message.ts)}>
            {time}
          </span>
        )}
      </div>
    </div>
  );
}
