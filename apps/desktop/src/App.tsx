import { useState } from "react";
import { useAgent } from "@/hooks/useAgent";
import { useTheme } from "@/hooks/useTheme";
import { Sidebar } from "@/components/Sidebar";
import { ChatArea } from "@/components/ChatArea";
import { SettingsDialog } from "@/components/SettingsDialog";
import { TitleBar } from "@/components/TitleBar";

/** 桌面主界面：自绘标题栏 + 左侧会话列表 + 右侧聊天区 + 设置页。 */
export default function App() {
  const agent = useAgent();
  const theme = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <TitleBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          sessions={agent.sessions}
          activeId={agent.activeId}
          conn={agent.conn}
          theme={theme.preference}
          onThemeChange={theme.setPreference}
          onNew={(workspace) => void agent.createSession(workspace)}
          onSwitch={(id) => void agent.switchSession(id)}
          onRename={(id, title) => void agent.renameSession(id, title)}
          onPin={(id, pinned) => void agent.pinSession(id, pinned)}
          onDelete={(id) => void agent.deleteSession(id)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        <ChatArea
          activeId={agent.activeId}
          messages={agent.messages}
          liveText={agent.liveText}
          tools={agent.tools}
          phase={agent.phase}
          pendingAction={agent.pendingAction}
          running={agent.running}
          error={agent.error}
          onSend={(t) => void agent.send(t)}
          onCancel={() => void agent.cancelRun()}
          onDecide={(allows, always) => void agent.decide(allows, always)}
          onAnswer={(text) => void agent.answer(text)}
          profiles={agent.profiles}
          activeProfile={agent.activeProfile}
          activeModel={agent.activeModel}
          configRevision={agent.configRevision}
          context={agent.context}
          onRefreshContext={() => void agent.refreshContext()}
          onSelectModel={(m) => void agent.selectModel(m)}
          listModels={agent.listModels}
        />
        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          getConfig={agent.getProviderConfig}
          saveProfiles={agent.saveProfiles}
          checkConfig={agent.checkProviderConfig}
          listModels={agent.listModels}
          getMcp={agent.getMcpServers}
          saveMcp={agent.saveMcpServers}
        />
      </div>
    </div>
  );
}