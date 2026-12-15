import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, type Stats, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { SkillInfo } from "@agent-platform/shared";
import { registerTool, unregisterTool } from "../tools/registry";
import { BUILTIN_SKILLS } from "./builtin";

// Skill 管理器：把 `~/.agent-platform/skills/<name>/SKILL.md` 里的操作手册
// 注册成轻量工具 `skill_<name>`，模型在需要时调用它拿到手册正文，再按手册
// 驱动现有工具（file_read / write_memo / doc_* 等）完成任务。
//
// 上下文收益：常驻模型上下文的只有 skill 的一行 `description`（bindTools 时注入），
// SKILL.md 全文只在 `skill_<name>` 被调用后、作为工具结果进入对话流；对话流
// 受长会话压缩（compaction）覆盖，超窗口后会被摘要吸收。从而避免把大段手册
// 永久塞进每次请求。
//
// 设计要点（对齐 Agent Skills 开放规范）：
// - 目录即约定：每个子目录一个 skill，文件名固定 SKILL.md，目录名 = skill 名（= frontmatter 的 name）；
// - frontmatter（`---` 包裹的 YAML）里 description 必填（写「做什么 + 什么时候用」，是触发的唯一依据）；
//   另兼容 `when_to_use`（自定义扩展，可选）；缺失 description 时用正文首行兜底；
// - skill 只读、只返回手册正文，`risk: "low"`，不写文件、不执行脚本。

/** skills 根目录（`~` 前缀展开）。 */
export const DEFAULT_SKILLS_DIR = "~/.agent-platform/skills";

/** 工具名统一前缀：`skill_<name>`。 */
const TOOL_PREFIX = "skill_";

/** skill 名合法字符与长度（对齐 Agent Skills 开放规范）：1–64 字符，小写字母/数字/连字符。 */
const NAME_RE = /^[a-z0-9-]{1,64}$/;

/** skill_ 工具的入参 schema：可选 query，无实际用途，仅让模型能以某种参数调用。 */
const SkillCallSchema = z.object({
  /** 需要手册的哪部分（可选，忽略）。 */
  query: z.string().optional(),
});

/** 展开 `~` 前缀到用户主目录。 */
function resolveHome(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/**
 * 解析 `---` 包裹的 frontmatter。
 *
 * 仅支持若干已知键（description / when_to_use），值取第一组非空文本；
 * 不引入 yaml 依赖，保持最小。
 *
 * @param content 完整 SKILL.md 正文。
 * @returns 解析出的元信息与剥离 frontmatter 后的正文。
 */
function splitFrontmatter(content: string): {
  meta: Record<string, string>;
  body: string;
} {
  const meta: Record<string, string> = {};
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { meta, body: content };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return { meta, body: content };
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const m = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (m) meta[m[1]] = m[2].trim();
  }
  return { meta, body: lines.slice(end + 1).join("\n").trim() };
}

/** 由正文/元信息确定 description 与 whenToUse。 */
function describe(meta: Record<string, string>, body: string): { description: string; whenToUse?: string } {
  const whenToUse = meta.when_to_use;
  const description =
    meta.description || body.split(/\r?\n/).find((l) => l.trim()) || "自定义技能";
  return { description, whenToUse };
}

/**
 * 把一份 SKILL.md 原文解析成 SkillInfo（content 保留完整原文，含 frontmatter；
 * 这样前端「编辑」拿到的是完整文件、保存写回不丢 frontmatter）。
 * 磁盘技能与内置技能（其 content 是完整的 SKILL.md 文档）共用，行为一致。
 *
 * 注意：注册成工具时模型看到的是**正文 body**（frontmatter 已剥离）——见 bodyOf。
 */
function parseDoc(name: string, raw: string): SkillInfo {
  const { meta, body } = splitFrontmatter(raw);
  const { description, whenToUse } = describe(meta, body);
  return { name, description, whenToUse, content: raw };
}

/** 取 SKILL.md 原文的正文部分（剥离 frontmatter）；供工具返回值使用。 */
function bodyOf(raw: string): string {
  return splitFrontmatter(raw).body;
}

/**
 * 校验并规范化 skill 名（对齐 Agent Skills 开放规范）。
 *
 * 规则：1–64 字符；仅小写字母、数字、连字符；不能以连字符开头/结尾；不能含连续连字符。
 *
 * @throws 名称为空或不满足上述规则时抛错。
 */
export function validSkillName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error("skill 名称不能为空");
  if (!NAME_RE.test(n)) {
    throw new Error(
      `skill 名称须为 1–64 个小写字母、数字或连字符（-）: ${n}`,
    );
  }
  if (n.startsWith("-") || n.endsWith("-")) {
    throw new Error(`skill 名称不能以连字符开头或结尾: ${n}`);
  }
  if (n.includes("--")) {
    throw new Error(`skill 名称不能包含连续的连字符: ${n}`);
  }
  return n;
}

/** description 长度上限（对齐 Agent Skills 规范）。 */
const DESCRIPTION_MAX = 1024;

/**
 * 校验 SKILL.md 内容是否符合规范（在落盘前调用）。
 *
 * - frontmatter 若声明了 `name`，必须与目录名（name）一致；
 * - `description` 若存在，不能超过 1024 字符。
 *
 * @throws 不符合上述规则时抛错。
 */
export function validateSkillContent(name: string, content: string): void {
  const { meta } = splitFrontmatter(content);
  if (meta.name && meta.name !== name) {
    throw new Error(`frontmatter 的 name（${meta.name}）必须与技能名（${name}）一致`);
  }
  if (meta.description && meta.description.length > DESCRIPTION_MAX) {
    throw new Error(`description 超过 ${DESCRIPTION_MAX} 字符上限（当前 ${meta.description.length}）`);
  }
}

export class SkillManager {
  /** skills 根目录（展开后的绝对路径）。 */
  readonly dir: string;
  /** 已注册 skill 名 → 元信息。 */
  private readonly registry = new Map<string, SkillInfo>();
  /** 内置技能名集合（只读、来自代码；不可创建/删除/覆盖）。 */
  private readonly builtinNames = new Set(BUILTIN_SKILLS.map((s) => s.name));

  /**
   * @param skillsDir skills 根目录，默认 `~/.agent-platform/skills`。
   * @param onToolsChanged 工具增删后的回调（runtime 重建图，让模型重新绑定工具）。
   */
  constructor(
    skillsDir: string = DEFAULT_SKILLS_DIR,
    private readonly onToolsChanged?: () => void,
  ) {
    this.dir = resolveHome(skillsDir);
    mkdirSync(this.dir, { recursive: true });
  }

  /** skill 目录绝对路径。 */
  private skillDir(name: string): string {
    return join(this.dir, validSkillName(name));
  }

  /** SKILL.md 绝对路径。 */
  private skillFile(name: string): string {
    return join(this.skillDir(name), "SKILL.md");
  }

  /** 读取并解析单个 skill 的正文与元信息。 */
  private readOne(name: string): SkillInfo {
    const raw = readFileSync(this.skillFile(name), "utf8");
    return parseDoc(name, raw);
  }

  /**
   * 扫描目录并把每个 skill 注册成工具 `skill_<name>`。
   * 已注册的同名 skill 先反注册再重建，保证与磁盘一致；内置技能始终注册。
   *
   * @returns 扫描到的全部 skill 元信息（含内置）。
   */
  scan(): SkillInfo[] {
    // 反注册当前全部，再按磁盘 + 内置重建（简单且幂等）。
    for (const name of [...this.registry.keys()]) this.unregister(name);
    this.registry.clear();

    const skills: SkillInfo[] = [];
    // 内置技能（代码分发、只读）：先注册，名字被保留。content 是完整 SKILL.md，
    // 与磁盘技能同样解析，description 以 frontmatter 为准；工具返回正文 body。
    for (const b of BUILTIN_SKILLS) {
      const parsed = parseDoc(b.name, b.content ?? "");
      const info: SkillInfo = { ...parsed, builtin: true };
      this.registerInternal(info, () => bodyOf(b.content ?? ""));
      skills.push(info);
    }
    for (const entry of readdirSync(this.dir)) {
      const dir = join(this.dir, entry);
      let st: Stats;
      try {
        st = statSync(dir);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      // 目录存在但缺 SKILL.md 的跳过（不是合法 skill）；与内置同名的用户目录忽略（内置优先）。
      if (!this.exists(entry) || this.builtinNames.has(entry)) continue;
      const info = this.readOne(entry);
      this.registerInternal(info, () => bodyOf(this.readOne(info.name).content ?? ""));
      skills.push(info);
    }
    // 工具集变化后重建图。
    this.onToolsChanged?.();
    return skills;
  }

  /**
   * 注册单个 skill 工具（内部，不做磁盘 IO）。
   *
   * @param info skill 元信息。
   * @param loadContent 调用时取手册正文的函数（用户技能读磁盘，内置技能返回静态正文）。
   */
  private registerInternal(info: SkillInfo, loadContent: () => string): void {
    const toolName = TOOL_PREFIX + info.name;
    // 全局注册表可能残留同名工具（另一个 SkillManager 实例 / 旧进程内重建），先反注册再注册，保证幂等。
    unregisterTool(toolName);
    registerTool({
      name: toolName,
      description: info.description,
      schema: SkillCallSchema,
      risk: "low",
      run: async () => {
        // 调用时才取正文（用户技能再读磁盘，拿到最新内容）。
        try {
          return { skill: info.name, content: loadContent() };
        } catch (err) {
          return { error: `读取技能失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    });
    this.registry.set(info.name, info);
  }

  /** 反注册某 skill 的工具。 */
  private unregister(name: string): void {
    unregisterTool(TOOL_PREFIX + name);
    this.registry.delete(name);
  }

  /** 目录下是否存在指定 skill 的 SKILL.md。 */
  private exists(name: string): boolean {
    try {
      return statSync(this.skillFile(name)).isFile();
    } catch {
      return false;
    }
  }

  /**
   * 列出全部已注册 skill（不含正文）。
   */
  list(): SkillInfo[] {
    // 若尚未注册，先扫描一遍，避免 runtime 未初始化时的空列表。
    if (this.registry.size === 0) this.scan();
    return [...this.registry.values()].map(({ name, description, whenToUse }) => ({
      name,
      description,
      whenToUse,
      ...(this.builtinNames.has(name) ? { builtin: true } : {}),
    }));
  }

  /**
   * 读取单个 skill 的完整信息（含正文）。
   *
   * @throws 不存在时抛错。
   */
  get(name: string): SkillInfo {
    validSkillName(name);
    if (this.builtinNames.has(name)) {
      const b = BUILTIN_SKILLS.find((s) => s.name === name)!;
      return { ...parseDoc(b.name, b.content ?? ""), builtin: true };
    }
    if (!this.exists(name)) throw new Error(`技能不存在: ${name}`);
    return this.readOne(name);
  }

  /**
   * 创建（或覆盖）一个 skill：写 SKILL.md 并用 content 覆盖正文，重新注册工具。
   *
   * @returns 创建后的元信息。
   * @throws 名称为内置技能名（保留）或内容不符合规范时抛错。
   */
  create(name: string, content: string): SkillInfo {
    validSkillName(name);
    if (this.builtinNames.has(name)) throw new Error(`技能名为内置技能保留，不可使用: ${name}`);
    if (!content.trim()) throw new Error("技能内容不能为空");
    validateSkillContent(name, content);
    const file = this.skillFile(name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, "utf8");
    // 覆盖同名旧工具再重建。
    this.unregister(name);
    const info = this.readOne(name);
    this.registerInternal(info, () => bodyOf(this.readOne(info.name).content ?? ""));
    this.onToolsChanged?.();
    return info;
  }

  /**
   * 删除一个 skill：移除目录并反注册工具。
   *
   * @throws 不存在或是内置技能时抛错。
   */
  delete(name: string): void {
    validSkillName(name);
    if (this.builtinNames.has(name)) throw new Error(`内置技能不可删除: ${name}`);
    if (!this.exists(name)) throw new Error(`技能不存在: ${name}`);
    rmSync(this.skillDir(name), { recursive: true, force: true });
    this.unregister(name);
    this.onToolsChanged?.();
  }
}
