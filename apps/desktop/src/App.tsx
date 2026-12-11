import { useAgent } from "@/hooks/useAgent";
import { Sidebar } from "@/components/Sidebar";
import { ChatArea } from "@/components/ChatArea";

/** 桌面主界面：左侧会话列表 + 右侧聊天区（聊天流/工具卡片/审批抽屉）。 */
export default function App() {
  const agent = useAgent();
  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      <Sidebar
        sessions={agent.sessions}
        activeId={agent.activeId}
        conn={agent.conn}
        onNew={(workspace) => void agent.createSession(workspace)}
        onSwitch={(id) => void agent.switchSession(id)}
      />
      <ChatArea
        activeId={agent.activeId}
        messages={agent.messages}
        liveText={agent.liveText}
        tools={agent.tools}
        pendingAction={agent.pendingAction}
        running={agent.running}
        error={agent.error}
        onSend={(t) => void agent.send(t)}
        onCancel={() => void agent.cancelRun()}
        onDecide={(allows) => void agent.decide(allows)}
      />
    </div>
  );
}