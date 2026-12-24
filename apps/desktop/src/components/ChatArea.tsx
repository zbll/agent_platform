import type { ContextStats, ModelListResult, PendingAction, ProviderProfile } from "@agent-platform/shared";
import { Loader2 } from "lucide-react";
import { ApprovalPanel } from "@/components/ApprovalPanel";
import { AskPanel } from "@/components/AskPanel";
import { Composer } from "@/components/chat/Composer";
import { ConversationView } from "@/components/chat/ConversationView";
import { ModelPicker } from "@/components/chat/ModelPicker";
import type { LiveItem, ToolLogEntry, UiMessage } from "@/hooks/useAgent";

interface ChatAreaProps {
  activeId: string | null;
  messages: UiMessage[];
  /** 本轮已固化的文本/工具批次（按发生顺序交错）。 */
  liveItems: LiveItem[];
  liveText: string;
  tools: ToolLogEntry[];
  /** 当前图节点（运行中用于显示"思考中/执行工具"等阶段）。 */
  phase: string | null;
  pendingAction: PendingAction | null;
  running: boolean;
  error: string | null;
  /** 临时提示（如 `/compact` 结果）。 */
  notice?: string | null;
  /** 正在生成摘要（`/compact`），期间给出明确反馈。 */
  compacting?: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  onDecide: (
    allows: string[],
    always: string[],
    alwaysRules: { callId: string; rule: string }[],
  ) => void;
  onAnswer: (text: string) => void;
  /** 从某条消息处新建分支（含该消息）。 */
  onBranch: (indexInclusive: number) => void;
  /** 回放该用户消息：移除其后的对话并重新生成。 */
  onReplay: (messageIndex: number) => void;
  /** 编辑该用户消息：移除其后的对话并用新文本重新生成。 */
  onEdit: (messageIndex: number, content: string) => void;
  /** 配置档（用于取当前生效档的 Base URL 来拉模型）。 */
  profiles: ProviderProfile[];
  activeProfile: string | null;
  activeModel: string | null;
  /** 配置档保存/切换次数；变化时重拉模型列表（Key 改了但档名/地址不变也能刷新）。 */
  configRevision: number;
  /** 当前会话的上下文占用估算。 */
  context: ContextStats | null;
  /** 重新拉取上下文占用（打开面板或配置变化时）。 */
  onRefreshContext: () => void;
  /** 选中模型后写回当前生效档。 */
  onSelectModel: (model: string) => void;
  /** 从 Base URL 拉取模型列表（用当前生效档已保存的 key）。 */
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }) => Promise<ModelListResult>;
}

// 桌面壳会注入 WS 地址；浏览器 dev 没有，需要另外起 core。
const inDesktopShell =
  typeof (globalThis as { __AGENT_WS_URL__?: unknown }).__AGENT_WS_URL__ === "string";

/**
 * 主聊天区：会话视图 + 输入区（右下角模型选择）+ 审批/澄清抽屉。
 */
export function ChatArea(props: ChatAreaProps) {
  const {
    activeId,
    messages,
    liveItems,
    liveText,
    tools,
    phase,
    pendingAction,
    running,
    error,
    notice,
    compacting,
    onSend,
    onCancel,
    onDecide,
    onAnswer,
    onBranch,
    onReplay,
    onEdit,
    profiles,
    activeProfile,
    activeModel,
    configRevision,
    context,
    onRefreshContext,
    onSelectModel,
    listModels,
  } = props;

  if (!activeId) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        <p className="max-w-xs text-center">
          选一个会话继续，或点左侧「新建」开始新对话。
          {!inDesktopShell && (
            <>
              <br />
              （先确保 core 已在运行：<code className="rounded bg-muted px-1">bun run core</code>）
            </>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ConversationView
        messages={messages}
        liveItems={liveItems}
        liveText={liveText}
        tools={tools}
        phase={phase}
        pendingAction={pendingAction}
        running={running}
        onBranch={onBranch}
        onReplay={onReplay}
        onEdit={onEdit}
      />

      {error && (
        <div className="border-t border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">{error}</div>
      )}

      {compacting ? (
        <div className="flex items-center gap-2 border-t bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          正在压缩上下文，请稍候…
        </div>
      ) : (
        notice && (
          <div className="border-t bg-muted/50 px-4 py-2 text-xs text-muted-foreground">{notice}</div>
        )
      )}

      <Composer
        running={running}
        busy={compacting}
        onSend={onSend}
        onCancel={onCancel}
        footer={
          <ModelPicker
            profiles={profiles}
            activeProfile={activeProfile}
            activeModel={activeModel}
            configRevision={configRevision}
            context={context}
            running={running}
            onRefreshContext={onRefreshContext}
            onSelectModel={onSelectModel}
            listModels={listModels}
          />
        }
      />

      <ApprovalPanel action={pendingAction} onDecide={onDecide} />
      <AskPanel action={pendingAction} onAnswer={onAnswer} />
    </div>
  );
}
