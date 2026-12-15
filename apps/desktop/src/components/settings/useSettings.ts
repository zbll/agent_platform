import { useEffect, useState } from "react";
import type {
  McpServerConfig,
  McpServerInfo,
  ProviderConfig,
  ProviderProfile,
  SearchConfig,
  SkillInfo,
} from "@agent-platform/shared";
import {
  mcpRowFromInfo,
  rowsFromConfig,
  textToHeaders,
  toProfiles,
  type McpDraft,
  type McpEditState,
  type McpRow,
  type ProfileEditState,
  type ProfileRow,
  type SkillEditState,
} from "./types";

export type SettingsTab = "model" | "search" | "mcp" | "skill" | "appearance";
export interface SettingsNotice {
  kind: "ok" | "err";
  text: string;
}

interface UseSettingsParams {
  open: boolean;
  getConfig: () => Promise<ProviderConfig>;
  saveProfiles: (input: {
    profiles: ProviderProfile[];
    active: string;
    keys?: Record<string, string>;
  }) => Promise<ProviderConfig>;
  getMcp: () => Promise<McpServerInfo[]>;
  saveMcp: (servers: Record<string, McpServerConfig>) => Promise<McpServerInfo[]>;
  getSearch: () => Promise<SearchConfig>;
  saveSearch: (provider: "bing" | "tavily", apiKey?: string) => Promise<SearchConfig>;
  /** 技能相关回调（skill.list/get/create/delete）。 */
  listSkills: () => Promise<SkillInfo[]>;
  getSkill: (name: string) => Promise<SkillInfo>;
  createSkill: (name: string, content: string) => Promise<SkillInfo>;
  deleteSkill: (name: string) => Promise<null>;
}

/**
 * 设置页状态与操作：配置档 CRUD、MCP 服务 CRUD、提示与 busy。
 *
 * 与渲染解耦，`SettingsDialog` 只负责布局与面板组合。
 */
export function useSettings({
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
}: UseSettingsParams) {
  const [tab, setTab] = useState<SettingsTab>("model");
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [activeName, setActiveName] = useState<string | null>(null);
  const [mcpRows, setMcpRows] = useState<McpRow[]>([]);
  const [skillRows, setSkillRows] = useState<SkillInfo[]>([]);
  const [searchProvider, setSearchProvider] = useState<"bing" | "tavily">("bing");
  const [searchKeySet, setSearchKeySet] = useState(false);
  const [searchApiKey, setSearchApiKey] = useState("");
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const [busy, setBusy] = useState(false);
  const [profileEdit, setProfileEdit] = useState<ProfileEditState | null>(null);
  const [mcpEdit, setMcpEdit] = useState<McpEditState | null>(null);
  const [skillEdit, setSkillEdit] = useState<SkillEditState | null>(null);

  // 打开时载入配置档、MCP 服务与搜索配置。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setNotice(null);
    setTab("model");
    setSearchApiKey("");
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
    getSearch()
      .then((s) => {
        if (!alive) return;
        setSearchProvider(s.provider);
        setSearchKeySet(s.keySet);
      })
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    listSkills()
      .then((list) => alive && setSkillRows(list))
      .catch((e) => alive && setNotice({ kind: "err", text: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [open, getConfig, getMcp, getSearch, listSkills]);

  /* ---------------- 技能（skills） ---------------- */

  const reloadSkills = async () => {
    const list = await listSkills();
    setSkillRows(list);
  };

  /** 打开技能弹窗：新建传空名；编辑已有技能时异步拉正文回填。 */
  const openSkillEdit = (name: string) => {
    if (!name) {
      setSkillEdit({ name: "", isNew: true, content: "" });
      return;
    }
    setSkillEdit({ name, isNew: false, content: "" });
    // 异步读回 SKILL.md 正文填充草稿（仅当仍编辑同一技能时更新）。
    void getSkill(name)
      .then((s) =>
        setSkillEdit((se) =>
          se && se.name === name ? { ...se, content: s.content ?? "", builtin: s.builtin } : se,
        ),
      )
      .catch((e) => setNotice({ kind: "err", text: (e as Error).message }));
  };

  const patchSkillDraft = (patch: Partial<SkillEditState>) =>
    setSkillEdit((se) => (se ? { ...se, ...patch } : se));

  /** 保存弹窗里的技能（新建或覆盖），成功后刷新列表并关闭弹窗。 */
  const saveSkillEdit = async () => {
    if (!skillEdit) return;
    const name = skillEdit.name.trim();
    if (!name) return setNotice({ kind: "err", text: "技能名不能为空" });
    if (!skillEdit.content.trim()) return setNotice({ kind: "err", text: "技能内容不能为空" });
    setBusy(true);
    setNotice(null);
    try {
      await createSkill(name, skillEdit.content);
      await reloadSkills();
      setNotice({ kind: "ok", text: `已保存技能：${name}` });
      setSkillEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /** 删除弹窗里正在编辑的技能，成功后刷新列表并关闭弹窗。 */
  const deleteSkillEdit = async () => {
    if (!skillEdit || skillEdit.isNew) return;
    setBusy(true);
    setNotice(null);
    try {
      await deleteSkill(skillEdit.name);
      await reloadSkills();
      setNotice({ kind: "ok", text: `已删除技能：${skillEdit.name}` });
      setSkillEdit(null);
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- 模型配置档 ---------------- */

  const persistProfiles = async (
    nextRows: ProfileRow[],
    active: string,
    keys?: Record<string, string>,
  ) => {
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
        : {
            name: `配置${profiles.length + 1}`,
            provider: "openai-compatible",
            model: "",
            baseUrl: "",
            hasKey: false,
          };
    setProfileEdit({ index, draft, apiKey: "" });
  };

  const patchDraft = (patch: Partial<ProfileRow>) =>
    setProfileEdit((pe) => (pe ? { ...pe, draft: { ...pe.draft, ...patch } } : pe));

  const setApiKey = (value: string) =>
    setProfileEdit((pe) => (pe ? { ...pe, apiKey: value } : pe));

  const saveProfileEdit = async () => {
    if (!profileEdit) return;
    const { index, draft, apiKey } = profileEdit;
    const name = draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "配置档名称不能为空" });
    if (profiles.some((p, i) => i !== index && p.name.trim() === name)) {
      return setNotice({ kind: "err", text: `配置档名称重复：${name}` });
    }
    const nextRows =
      index >= 0
        ? profiles.map((p, i) => (i === index ? { ...draft, name } : p))
        : [...profiles, { ...draft, name }];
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
      if (r.type === "stdio") {
        const args = r.args.trim();
        servers[name] = {
          type: "stdio",
          command: r.command.trim(),
          args: args ? args.split(/\s+/).filter(Boolean) : undefined,
          enabled: r.enabled,
        };
      } else {
        servers[name] = {
          type: r.type,
          url: r.url.trim(),
          headers: textToHeaders(r.headers),
          enabled: r.enabled,
        };
      }
    }
    const list = await saveMcp(servers);
    setMcpRows(list.map(mcpRowFromInfo));
    const errors = list.filter((s) => s.status === "error");
    setNotice({
      kind: errors.length ? "err" : "ok",
      text: errors.length
        ? `已保存；失败: ${errors.map((e) => `${e.name}(${e.error})`).join("、")}`
        : `已保存：${list
            .map((s) => `${s.name}(${s.status === "disabled" ? "停用" : `${s.tools} 工具`})`)
            .join("、")}`,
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
      ? {
          name: row.name,
          type: row.type,
          command: row.command,
          args: row.args,
          url: row.url,
          headers: row.headers,
          enabled: row.enabled,
        }
      : {
          name: "",
          type: "stdio",
          command: "",
          args: "",
          url: "",
          headers: "",
          enabled: true,
        };
    setMcpEdit({ key: row ? key : `new-${Date.now()}`, isNew: !row, draft });
  };

  const patchMcpDraft = (patch: Partial<McpDraft>) =>
    setMcpEdit((me) => (me ? { ...me, draft: { ...me.draft, ...patch } } : me));

  const saveMcpEdit = async () => {
    if (!mcpEdit) return;
    const name = mcpEdit.draft.name.trim();
    if (!name) return setNotice({ kind: "err", text: "服务名不能为空" });
    if (mcpEdit.draft.type === "stdio") {
      if (!mcpEdit.draft.command.trim()) return setNotice({ kind: "err", text: "命令不能为空" });
    } else {
      const url = mcpEdit.draft.url.trim();
      if (!url) return setNotice({ kind: "err", text: "URL 不能为空" });
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
      } catch {
        return setNotice({ kind: "err", text: "URL 必须是 http/https 地址" });
      }
    }
    try {
      textToHeaders(mcpEdit.draft.headers);
    } catch (e) {
      return setNotice({ kind: "err", text: (e as Error).message });
    }
    if (mcpRows.some((r) => r.key !== mcpEdit.key && r.name.trim() === name)) {
      return setNotice({ kind: "err", text: `服务名重复：${name}` });
    }
    const newRow: McpRow = {
      key: mcpEdit.key,
      name,
      type: mcpEdit.draft.type,
      command: mcpEdit.draft.command,
      args: mcpEdit.draft.args,
      url: mcpEdit.draft.url,
      headers: mcpEdit.draft.headers,
      enabled: mcpEdit.draft.enabled,
      tools: 0,
    };
    const nextRows = mcpEdit.isNew
      ? [...mcpRows, newRow]
      : mcpRows.map((r) => (r.key === mcpEdit.key ? { ...r, ...newRow } : r));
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

  /* ---------------- 搜索 ---------------- */

  const saveSearchSettings = async () => {
    const apiKey = searchApiKey.trim();
    if (searchProvider === "tavily" && !searchKeySet && !apiKey) {
      setNotice({ kind: "err", text: "Tavily 需要 API key" });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const s = await saveSearch(searchProvider, apiKey || undefined);
      setSearchProvider(s.provider);
      setSearchKeySet(s.keySet);
      setSearchApiKey("");
      setNotice({ kind: "ok", text: "搜索设置已保存" });
    } catch (e) {
      setNotice({ kind: "err", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return {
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
  };
}
