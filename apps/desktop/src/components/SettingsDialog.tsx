import type { ReactNode } from "react";
import { Cpu, Palette, Plug, Search, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { ThemePreference } from "@/hooks/useTheme";
import type {
  McpServerConfig,
  McpServerInfo,
  ModelListResult,
  ProviderConfig,
  ProviderProfile,
  SearchConfig,
  SkillInfo,
} from "@agent-platform/shared";
import { ModelPane } from "./settings/ModelPane";
import { McpPane } from "./settings/McpPane";
import { SearchPane } from "./settings/SearchPane";
import { SkillEditDialog } from "./settings/SkillEditDialog";
import { SkillPane } from "./settings/SkillPane";
import { ThemePane } from "./settings/ThemePane";
import { ProfileEditDialog } from "./settings/ProfileEditDialog";
import { McpEditDialog } from "./settings/McpEditDialog";
import { useSettings, type SettingsTab } from "./settings/useSettings";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前主题偏好（外观面板）。 */
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  getConfig: () => Promise<ProviderConfig>;
  saveProfiles: (input: {
    profiles: ProviderProfile[];
    active: string;
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }) => Promise<ModelListResult>;
  getMcp: () => Promise<McpServerInfo[]>;
  saveMcp: (servers: Record<string, McpServerConfig>) => Promise<McpServerInfo[]>;
  getSearch: () => Promise<SearchConfig>;
  saveSearch: (provider: "bing" | "tavily", apiKey?: string) => Promise<SearchConfig>;
  listSkills: () => Promise<SkillInfo[]>;
  getSkill: (name: string) => Promise<SkillInfo>;
  createSkill: (name: string, content: string) => Promise<SkillInfo>;
  deleteSkill: (name: string) => Promise<null>;
}

/**
 * 设置页容器：左侧大类（模型 / 搜索 / MCP 服务 / 外观），右侧内容。
 *
 * 状态与操作在 `useSettings`，具体面板与二级编辑弹窗拆在 `./settings/*`。
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const {
    open,
    onOpenChange,
    theme,
    onThemeChange,
    getConfig,
    saveProfiles,
    listModels,
    getMcp,
    saveMcp,
    getSearch,
    saveSearch,
    listSkills,
    getSkill,
    createSkill,
    deleteSkill,
  } = props;
  const {
    tab,
    setTab,
    profiles,
    activeName,
    mcpRows,
    searchProvider,
    searchKeySet,
    searchApiKey,
    setSearchProvider,
    setSearchApiKey,
    saveSearchSettings,
    notice,
    busy,
    profileEdit,
    setProfileEdit,
    mcpEdit,
    setMcpEdit,
    activate,
    openProfileEdit,
    patchDraft,
    setApiKey,
    saveProfileEdit,
    deleteProfileEdit,
    toggleMcp,
    openMcpEdit,
    patchMcpDraft,
    saveMcpEdit,
    deleteMcpEdit,
    skillRows,
    skillEdit,
    setSkillEdit,
    openSkillEdit,
    patchSkillDraft,
    saveSkillEdit,
    deleteSkillEdit,
  } = useSettings({
    open,
    getConfig,
    saveProfiles,
    getMcp,
    saveMcp,
    getSearch,
    saveSearch,
    listSkills,
    getSkill,
    createSkill,
    deleteSkill,
  });

  const navItem = (target: SettingsTab, label: string, icon: ReactNode) => (
    <button
      type="button"
      onClick={() => setTab(target)}
      className={cn(
        "flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm",
        tab === target ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/50",
      )}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>设置</DialogTitle>
            <DialogDescription>左侧选择类别，右侧配置。改动保存后即时生效。</DialogDescription>
          </DialogHeader>

          <div className="flex min-h-[340px] min-w-0 gap-3">
            <nav className="w-32 shrink-0 space-y-1 border-r pr-2">
              {navItem("model", "模型", <Cpu className="size-3.5" />)}
              {navItem("search", "搜索", <Search className="size-3.5" />)}
              {navItem("mcp", "MCP 服务", <Plug className="size-3.5" />)}
              {navItem("skill", "技能", <Sparkles className="size-3.5" />)}
              {navItem("appearance", "外观", <Palette className="size-3.5" />)}
            </nav>

            <div className="min-w-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto pr-1" style={{ maxHeight: "55vh" }}>
              {tab === "model" && (
                <ModelPane
                  profiles={profiles}
                  activeName={activeName}
                  busy={busy}
                  onActivate={(name) => void activate(name)}
                  onEdit={openProfileEdit}
                  onNew={() => openProfileEdit(-1)}
                />
              )}

              {tab === "mcp" && (
                <McpPane
                  rows={mcpRows}
                  busy={busy}
                  onToggle={(key) => void toggleMcp(key)}
                  onEdit={openMcpEdit}
                  onAdd={() => openMcpEdit("")}
                />
              )}

              {tab === "search" && (
                <SearchPane
                  provider={searchProvider}
                  keySet={searchKeySet}
                  apiKey={searchApiKey}
                  busy={busy}
                  onProviderChange={setSearchProvider}
                  onApiKeyChange={setSearchApiKey}
                  onSave={() => void saveSearchSettings()}
                />
              )}

              {tab === "skill" && (
                <SkillPane
                  skills={skillRows}
                  busy={busy}
                  onEdit={openSkillEdit}
                  onAdd={() => openSkillEdit("")}
                />
              )}

              {tab === "appearance" && (
                <ThemePane theme={theme} onChange={onThemeChange} />
              )}

              {notice && (
                <p className={cn("text-xs", notice.kind === "ok" ? "text-emerald-600" : "text-red-600")}>
                  {notice.text}
                </p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProfileEditDialog
        profileEdit={profileEdit}
        canDelete={profiles.length > 1}
        busy={busy}
        listModels={listModels}
        onPatchDraft={patchDraft}
        onApiKeyChange={setApiKey}
        onSave={() => void saveProfileEdit()}
        onDelete={() => void deleteProfileEdit()}
        onClose={() => setProfileEdit(null)}
      />

      <McpEditDialog
        mcpEdit={mcpEdit}
        busy={busy}
        onPatchDraft={patchMcpDraft}
        onSave={() => void saveMcpEdit()}
        onDelete={() => void deleteMcpEdit()}
        onClose={() => setMcpEdit(null)}
      />

      <SkillEditDialog
        skillEdit={skillEdit}
        busy={busy}
        onPatchDraft={patchSkillDraft}
        onSave={() => void saveSkillEdit()}
        onDelete={() => void deleteSkillEdit()}
        onClose={() => setSkillEdit(null)}
      />
    </>
  );
}
