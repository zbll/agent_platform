import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTool, listTools, unregisterTool } from "../src/tools/registry";
import { SkillManager, validSkillName, validateSkillContent } from "../src/skills/manager";

// 每个用例用独立临时目录隔离 skills 根目录；结束后清理并反注册其工具。
const tempDirs: string[] = [];
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), "skills-test-"));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
  // 清理测试期间注册的 skill_<...> 工具，避免污染全局注册表（其它用例/文件）。
  for (const t of listTools()) {
    if (t.name.startsWith("skill_")) unregisterTool(t.name);
  }
});

describe("skill 名称校验（对齐 Agent Skills 规范）", () => {
  it("仅允许小写字母/数字/连字符，且无首尾连字符、无连续连字符、≤64 字符", () => {
    expect(validSkillName("meeting-notes")).toBe("meeting-notes");
    expect(validSkillName("weekly-report2")).toBe("weekly-report2");
    expect(() => validSkillName("")).toThrow();
    // 不允许大写、空格、下划线、斜杠
    expect(() => validSkillName("Bad Name")).toThrow();
    expect(() => validSkillName("PDF-Processing")).toThrow();
    expect(() => validSkillName("weekly_report")).toThrow();
    expect(() => validSkillName("a/b")).toThrow();
    // 不能以连字符开头/结尾，不能连续连字符
    expect(() => validSkillName("-pdf")).toThrow();
    expect(() => validSkillName("pdf-")).toThrow();
    expect(() => validSkillName("pdf--processing")).toThrow();
    // 长度上限 64
    expect(validSkillName("a".repeat(64))).toBe("a".repeat(64));
    expect(() => validSkillName("a".repeat(65))).toThrow();
  });

  it("validateSkillContent：frontmatter name 须与技能名一致；description ≤1024", () => {
    expect(() =>
      validateSkillContent("meeting-notes", "---\nname: meeting-notes\ndescription: ok\n---\n\n正文"),
    ).not.toThrow();
    expect(() =>
      validateSkillContent("meeting-notes", "---\nname: other-name\ndescription: ok\n---\n\n正文"),
    ).toThrow();
    expect(() =>
      validateSkillContent("x", `---\ndescription: ${"a".repeat(1025)}\n---\n\n正文`),
    ).toThrow();
    // 未声明 name 时不做一致性校验（name 来自目录名）。
    expect(() => validateSkillContent("x", "---\ndescription: ok\n---\n\n正文")).not.toThrow();
  });
});

describe("SkillManager 扫描与注册", () => {
  it("扫描目录把每个 SKILL.md 注册成 skill_<name> 工具", () => {
    const dir = makeDir();
    mkdirSync(join(dir, "meeting-notes"), { recursive: true });
    writeFileSync(
      join(dir, "meeting-notes", "SKILL.md"),
      "---\ndescription: 整理会议纪要\nwhen_to_use: 当用户要整理会议记录时\n---\n\n## 步骤\n1. 读文件\n2. 写纪要\n",
    );
    // 缺 SKILL.md 的目录不是合法 skill，应跳过。
    mkdirSync(join(dir, "empty-dir"), { recursive: true });

    const mgr = new SkillManager(dir);
    const list = mgr.scan();
    // 内置 create-skill 始终存在；其余是用户技能。
    const userSkills = list.filter((s) => !s.builtin);
    expect(userSkills.map((s) => s.name)).toEqual(["meeting-notes"]);
    expect(userSkills[0].description).toBe("整理会议纪要");
    expect(userSkills[0].whenToUse).toBe("当用户要整理会议记录时");

    const tool = getTool("skill_meeting-notes");
    expect(tool).toBeDefined();
    expect(tool!.risk).toBe("low");
    expect(tool!.description).toBe("整理会议纪要");
  });

  it("无 frontmatter 时用正文首行兜底 description", () => {
    const dir = makeDir();
    mkdirSync(join(dir, "plain"), { recursive: true });
    writeFileSync(join(dir, "plain", "SKILL.md"), "这是第一行\n更多说明");
    const mgr = new SkillManager(dir);
    const info = mgr.scan().find((s) => s.name === "plain")!;
    expect(info.description).toBe("这是第一行");
  });

  it("调用 skill_<name> 工具返回 SKILL.md 正文（不含 frontmatter）", async () => {
    const dir = makeDir();
    mkdirSync(join(dir, "x"), { recursive: true });
    writeFileSync(join(dir, "x", "SKILL.md"), "---\ndescription: 简介\n---\n\n正文内容");
    const mgr = new SkillManager(dir);
    mgr.scan();
    const tool = getTool("skill_x")!;
    const result = (await tool.run({}, {})) as { skill: string; content: string };
    expect(result.skill).toBe("x");
    expect(result.content).toBe("正文内容");
  });
});

describe("SkillManager 增删（热加载）", () => {
  it("create 写入文件并注册工具；delete 反注册", () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    mgr.scan();
    expect(listTools().some((t) => t.name === "skill_demo")).toBe(false);

    const created = mgr.create("demo", "---\ndescription: 示例技能\n---\n\n做点什么");
    expect(created.description).toBe("示例技能");
    expect(getTool("skill_demo")).toBeDefined();

    mgr.delete("demo");
    expect(getTool("skill_demo")).toBeUndefined();
  });

  it("create 覆盖同名 skill 不报重复注册", () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    mgr.scan();
    mgr.create("dup", "---\ndescription: 第一版\n---\n\nA");
    expect(() => mgr.create("dup", "---\ndescription: 第二版\n---\n\nB")).not.toThrow();
    expect(getTool("skill_dup")!.description).toBe("第二版");
    mgr.delete("dup");
  });

  it("get 返回完整 SKILL.md 原文（含 frontmatter）；不存在时抛错", () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    const raw = "---\ndescription: d\n---\n\n正文";
    mgr.create("g", raw);
    // get 给前端编辑用：保留完整原文（含 frontmatter），保存写回不丢。
    expect(mgr.get("g").content).toBe(raw);
    expect(() => mgr.get("nope")).toThrow();
  });
});

describe("内置技能 create-skill", () => {
  it("scan 后内置 create-skill 已注册为 skill_create-skill 工具，且标记 builtin", async () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    mgr.scan();
    const info = mgr.list().find((s) => s.name === "create-skill");
    expect(info?.builtin).toBe(true);
    const tool = getTool("skill_create-skill");
    expect(tool).toBeDefined();
    const result = (await tool!.run({}, {})) as { skill: string; content: string };
    expect(result.skill).toBe("create-skill");
    expect(result.content).toContain("create_skill");
  });

  it("内置技能不可创建/覆盖/删除（名字保留）", () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    mgr.scan();
    expect(() => mgr.create("create-skill", "x")).toThrow();
    expect(() => mgr.delete("create-skill")).toThrow();
  });

  it("内置技能 get 返回只读正文（带 builtin 标记）", () => {
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    const info = mgr.get("create-skill");
    expect(info.builtin).toBe(true);
    expect(info.content).toContain("SKILL.md");
  });
});

describe("create_skill 内置工具", () => {
  it("通过 ctx.createSkill 回调落盘并返回元信息；未注入回调时报错", async () => {
    // 内置工具经 registerBuiltins 副作用注册。
    await import("../src/tools/registerBuiltins");
    const tool = getTool("create_skill")!;
    expect(tool).toBeDefined();
    expect(tool.risk).toBe("medium");

    // 未注入回调 → 返回 ok:false。
    const noCb = (await tool.run({ name: "demo", content: "x" }, {})) as { ok: boolean };
    expect(noCb.ok).toBe(false);

    // 注入回调 → 调用并返回元信息。
    const dir = makeDir();
    const mgr = new SkillManager(dir);
    mgr.scan();
    const ok = (await tool.run(
      { name: "ai-made", content: "---\ndescription: AI 生成\n---\n\n步骤" },
      { createSkill: (n: string, c: string) => mgr.create(n, c) },
    )) as { ok: boolean; name: string; description: string };
    expect(ok).toEqual({ ok: true, name: "ai-made", description: "AI 生成" });
    expect(getTool("skill_ai-made")).toBeDefined();
  });
});
