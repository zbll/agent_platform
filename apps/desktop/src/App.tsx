import { useState } from "react";
import { useAgent } from "@/hooks/useAgent";
import { useTheme } from "@/hooks/useTheme";
import { Sidebar } from "@/components/Sidebar";
import { ChatArea } from "@/components/ChatArea";
import { SettingsDialog } from "@/components/SettingsDialog";
import { OnboardingDialog } from "@/components/onboarding/OnboardingDialog";
import { TitleBar } from "@/components/TitleBar";
import { onboardingDismissed, setOnboardingDismissed } from "@/lib/preferences";

/**
 * 桌面主界面：自绘标题栏 + 左侧会话列表 + 右侧聊天区 + 设置页。
 */
export default function App() {
  const agent = useAgent();
  const theme = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissed, setDismissed] = useState(onboardingDismissed);

  // 已连接、配置已读取且 core 判断仍缺可用 provider 时，引导首次配置。
  const showOnboarding =
    agent.conn === "connected" && agent.configLoaded && agent.needsSetup && !dismissed;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <TitleBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          sessions={agent.sessions}
          activeId={agent.activeId}
          conn={agent.conn}
          sessionStatus={agent.sessionStatus}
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
          liveItems={agent.liveItems}
          liveText={agent.liveText}
          tools={agent.tools}
          phase={agent.phase}
          pendingAction={agent.pendingAction}
          running={agent.running}
          error={agent.error}
          notice={agent.notice}
          compacting={agent.compacting}
          onSend={(t) => void agent.send(t)}
          onCancel={() => void agent.cancelRun()}
          onDecide={(allows, always, alwaysRules) => void agent.decide(allows, always, alwaysRules)}
          onAnswer={(text) => void agent.answer(text)}
          onBranch={(index) => void agent.branchAt(index)}
          onReplay={(index) => void agent.replayAt(index)}
          onEdit={(index, content) => void agent.editAt(index, content)}
          profiles={agent.profiles}
          activeProfile={agent.activeProfile}
          activeModel={agent.activeModel}
          configRevision={agent.configRevision}
          context={agent.context}
          onRefreshContext={agent.refreshContext}
          onSelectModel={(m) => void agent.selectModel(m)}
          listModels={agent.listModels}
        />
        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          theme={theme.preference}
          onThemeChange={theme.setPreference}
          getConfig={agent.getProviderConfig}
          saveProfiles={agent.saveProfiles}
          listModels={agent.listModels}
          getMcp={agent.getMcpServers}
          saveMcp={agent.saveMcpServers}
          getSearch={agent.getSearchConfig}
          saveSearch={agent.saveSearchConfig}
          listSkills={agent.listSkills}
          getSkill={agent.getSkill}
          createSkill={agent.createSkill}
          deleteSkill={agent.deleteSkill}
        />
        <OnboardingDialog
          open={showOnboarding}
          saveProfiles={agent.saveProfiles}
          onComplete={(workspace) => {
            setOnboardingDismissed(true);
            setDismissed(true);
            void agent.createSession(workspace);
          }}
          onSkip={() => {
            setOnboardingDismissed(true);
            setDismissed(true);
          }}
        />
      </div>
    </div>
  );
}