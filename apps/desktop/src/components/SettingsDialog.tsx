import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Cpu, Plug } from "lucide-react";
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
import type { McpServerConfig, McpServerInfo, ProviderConfig, ProviderProfile } from "@agent-platform/shared";
import { ModelPane } from "./settings/ModelPane";
import { McpPane } from "./settings/McpPane";
import { ProfileEditDialog } from "./settings/ProfileEditDialog";
import { McpEditDialog } from "./settings/McpEditDialog";
import {
  mcpRowFromInfo,
  rowsFromConfig,
  toProfiles,
  type McpDraft,
  type McpEditState,
  type McpRow,
  type ProfileEditState,
  type ProfileRow,
} from "./settings/types";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  getConfig: () => Promise<ProviderConfig>;
  saveProfiles: (input: {
    profiles: ProviderProfile[];
    active: string;
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
  checkConfig: () => Promise<{ ok: boolean; message: string }>;
  listModels: (params: {
    provider: string;
    baseUrl?: string;
    profileName?: string;
    apiKey?: string;
  }) => Promise<{ models: string[]; error?: string }>;
  getMcp: () => Promise<McpServerInfo[]>;
  saveMcp: (servers: Record<string, McpServerConfig>) => Promise<McpServerInfo[]>;
}

type Tab = "model" | "mcp";

/**
 * 设置页容器：左侧大类（模型 / MCP 服务），右侧内容。
 * 具体面板与二级编辑弹窗拆在 `./settings/*`。
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onOpenChange, getConfig, saveProfiles, listModels, getMcp, saveMcp } = props;
  const [tab, setTab] = useState<Tab>("model");
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [mcpRows, setMcpRows] = useState<McpRow[]>([]);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [profileEdit, setProfileEdit] = useState<ProfileEditState | null>(null);
  const [mcpEdit, setMcpEdit] = useState<McpEditState | null>(null);

  // 打开时载入配置档与 MCP 服务
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    setTab("model");
    getConfig()
      .then((c) => {
        if (!alive) return;
        const list: ProfileRow[] =
          c.profiles && c.profiles.length > 0
            ? rowsFromConfig(c)
            : [
                {
                  name: c.activeName ?? "default",
                  provider: c.provider,
                  model: c.model,
                  baseUrl: c.baseUrl ?? "",
                  hasKey: c.keySet,
                },
              ];
        setProfiles(list);
        setActiveName(c.activeName ?? list[0]?.name ?? null);
      })
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    getMcp()
      .then((list) => alive && setMcpRows(list.map(mcpRowFromInfo)))
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /* ---------------- 模型配置档 ---------------- */

  const persistProfiles = async (nextRows: ProfileRow[], active: string, keys?: Record<string, string>) => {
    const c = await saveProfiles({ profiles: toProfiles(nextRows), active, keys });
    setProfiles(rowsFromConfig(c));
    setActiveName(c.activeName ?? active);
    setNotice({ kind: "ok", text: `已保存，当前生效：${c.activeName ?? active}` });
  };

  const activate = async (name: string) => {
    if (name === activeName) return;
    setBusy(true);
    setNotice(null);
    try {
      await persistProfiles(profiles, name);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const openProfileEdit = (index: number) => {
    const draft: ProfileRow =
      index >= 0
        ? { ...profiles[index] }
        : { name: `配置${profiles.length + 1}`, provider: "openai-compatible", model: "", baseUrl: "", hasKey: false };
    setProfileEdit({ index, draft, apiKey: "" });
  };

  const patchDraft = (patch: Partial<ProfileRow>) =>
    setProfileEdit((pe) => (pe ? { ...pe, draft: { ...pe.draft, ...patch } } : pe));

  const saveProfileEdit = async () => {
    if (!profileEdit) return;
    const { index, draft, apiKey } = profileEdit;
    const name = draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "配置档名称不能为空" });
    if (profiles.some((p, i) => i !== index && p.name.trim() === name)) {
      return setNotice({ kind: "err", text: `配置档名称重复：${name}` });
    }
    const nextRows =
      index >= 0 ? profiles.map((p, i) => (i === index ? { ...draft, name } : p)) : [...profiles, { ...draft, name }];
    const active = activeName && nextRows.some((p) => p.name === activeName) ? activeName : nextRows[0]!.name;
    setBusy(true);
    setNotice(null);
    try {
      const keys = apiKey ? { [name]: apiKey } : undefined;
      await persistProfiles(nextRows, active, keys);
      setProfileEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const deleteProfileEdit = async () => {
    if (!profileEdit || profiles.length <= 1) return;
    const nextRows = profiles.filter((_, i) => i !== profileEdit.index);
    const active = activeName && nextRows.some((p) => p.name === activeName) ? activeName : nextRows[0]!.name;
    setBusy(true);
    setNotice(null);
    try {
      await persistProfiles(nextRows, active);
      setProfileEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- MCP 服务 ---------------- */

  const persistMcp = async (nextRows: McpRow[]) => {
    const servers: Record<string, McpServerConfig> = {};
    for (const r of nextRows) {
      const name = r.name.trim();
      if (!name) continue;
      const args = r.args.trim();
      servers[name] = {
        type: "stdio",
        command: r.command.trim(),
        args: args ? args.split(/\s+/).filter(Boolean) : undefined,
        enabled: r.enabled,
      };
    }
    const list = await saveMcp(servers);
    setMcpRows(list.map(mcpRowFromInfo));
    const errors = list.filter((s) => s.status === "error");
    setNotice({
      kind: errors.length ? "err" : "ok",
      text: errors.length
        ? `已保存；失败: ${errors.map((e) => `${e.name}(${e.error})`).join("、")}`
        : `已保存：${list.map((s) => `${s.name}(${s.status === "disabled" ? "停用" : `${s.tools} 工具`})`).join("、")}`,
    });
  };

  const toggleMcp = async (key: string) => {
    const nextRows = mcpRows.map((r) => (r.key === key ? { ...r, enabled: !r.enabled } : r));
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const openMcpEdit = (key: string) => {
    const row = mcpRows.find((r) => r.key === key);
    const draft: McpDraft = row
      ? { name: row.name, command: row.command, args: row.args, enabled: row.enabled }
      : { name: "", command: "", args: "", enabled: true };
    setMcpEdit({ key: row ? key : `new-${Date.now()}`, isNew: !row, draft });
  };

  const patchMcpDraft = (patch: Partial<McpDraft>) =>
    setMcpEdit((me) => (me ? { ...me, draft: { ...me.draft, ...patch } } : me));

  const saveMcpEdit = async () => {
    if (!mcpEdit) return;
    const name = mcpEdit.draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "服务名不能为空" });
    if (!mcpEdit.draft.command.trim()) return setNotice({ kind: "err", text: "命令不能为空" });
    if (mcpRows.some((r) => r.key !== mcpEdit.key && r.name.trim() === name)) {
      return setNotice({ kind: "err", text: `服务名重复：${name}` });
    }
    const newRow: McpRow = {
      key: mcpEdit.key,
      name,
      command: mcpEdit.draft.command,
      args: mcpEdit.draft.args,
      enabled: mcpEdit.draft.enabled,
      tools: 0,
    };
    const nextRows = mcpEdit.isNew ? [...mcpRows, newRow] : mcpRows.map((r) => (r.key === mcpEdit.key ? { ...r, ...newRow } : r));
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
      setMcpEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const deleteMcpEdit = async () => {
    if (!mcpEdit || mcpEdit.isNew) return;
    const nextRows = mcpRows.filter((r) => r.key !== mcpEdit.key);
    setBusy(true);
    setNotice(null);
    try {
      await persistMcp(nextRows);
      setMcpEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 渲染 ---------------- */

  const navItem = (t: Tab, label: string, icon: ReactNode) => (
    <button
      onClick={() => setTab(t)}
      className={cn(
        "flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm",
        tab === t ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/50",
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

          <div className="flex min-h-[340px] gap-3">
            <nav className="w-32 shrink-0 space-y-1 border-r pr-2">
              {navItem("model", "模型", <Cpu className="size-3.5" />)}
              {navItem("mcp", "MCP 服务", <Plug className="size-3.5" />)}
            </nav>

            <div className="min-w-0 flex-1 space-y-3 overflow-y-auto pr-1" style={{ maxHeight: "55vh" }}>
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
        onApiKeyChange={(value) => setProfileEdit((pe) => (pe ? { ...pe, apiKey: value } : pe))}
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
    </>
  );
}
