import { z } from "zod";
import { registerTool } from "../registry";

// 内置工具 `create_skill`：让模型在对话里（配合 create-skill 技能）把编写好的
// 操作手册落盘成一个新 skill。写 `~/.agent-platform/skills/<name>/SKILL.md`
// 并热注册成工具 `skill_<name>`。
//
// medium 风险（写用户目录、新增一个会话可见的工具）→ 触发审批；
// 真正的落盘走 ToolContext.createSkill 回调（由 runtime 注入，指向 SkillManager），
// 工具本身不直接碰文件系统。

/** 参数 schema：skill 名（小写字母/数字/-/_）+ SKILL.md 正文（含可选 frontmatter）。 */
const CreateSkillSchema = z.object({
  name: z.string().min(1),
  content: z.string().min(1),
});

registerTool({
  name: "create_skill",
  description:
    "把一份 agent 操作手册保存为一个新技能（skill）。name 用小写字母/数字/连字符（1–64 字符，不能以连字符开头或结尾、不能连续连字符）；content 是 SKILL.md 正文（YAML frontmatter 里写 name 和 description，后接 Markdown 指令）。",
  schema: CreateSkillSchema,
  risk: "medium",
  run: async (rawArgs, ctx) => {
    const { name, content } = CreateSkillSchema.parse(rawArgs);
    if (!ctx.createSkill) {
      return { ok: false, error: "create_skill 未接入运行时（无法写入技能目录）" };
    }
    try {
      const info = ctx.createSkill(name, content);
      return { ok: true, name: info.name, description: info.description };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
});
