import { describe, expect, it } from "bun:test";
import { exists, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PendingAction, ServerEvent } from "@agent-platform/shared";

import { AgentRuntime } from "../src/server/runtime";
import { loadConfig } from "../src/config";
import { writeAllowRule } from "../src/tools/permissions";

describe("ReAct 图审批闭环（mock 模型）", () => {
  it("挂起 → 批准 → 工具写入工作区文件", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      // 第一轮：mock 模型对「记录」回复产生 write_memo 工具调用 → 挂起等审批
      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "帮我记录一下", (ev) => events.push(ev));
      expect(outcome.finished).toBe(false); // 未完成：等待审批

      const interrupt = events.find((e) => e.kind === "interrupt");
      expect(interrupt).toBeDefined();
      const action = (interrupt as Extract<ServerEvent, { kind: "interrupt" }>).action;
      expect(action.kind).toBe("tool_approval");
      if (action.kind !== "tool_approval") throw new Error("预期 tool_approval");
      const callId = action.calls[0]!.id;
      expect(action.calls[0]!.name).toBe("write_memo");
      expect(action.calls[0]!.risk).toBe("medium");

      // 第二轮：批准该调用
      const events2: ServerEvent[] = [];
      const outcome2 = await rt.resume(
        session.id,
        { kind: "tool_approval", allows: [callId] },
        (ev) => events2.push(ev),
      );
      expect(outcome2.finished).toBe(true); // 工具执行后 agent 完成本轮
      expect(await exists(join(wsDir, "note.md"))).toBe(true);
      expect(events2.some((e) => e.kind === "done")).toBe(true);

      // 会话里能看到工具结果
      const msgs = await rt.messages(session.id);
      expect(msgs.some((m) => m.role === "tool")).toBe(true);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it("挂起 → 全部拒绝 → 不执行工具，agent 收到拒绝并收尾", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "帮我记录一下", (ev) => events.push(ev));
      expect(outcome.finished).toBe(false);

      const interrupt = events.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      const action = interrupt?.action as PendingAction;
      expect(action.kind).toBe("tool_approval");

      const events2: ServerEvent[] = [];
      const outcome2 = await rt.resume(session.id, { kind: "tool_approval", allows: [] }, (ev) => events2.push(ev));
      expect(outcome2.finished).toBe(true);
      expect(await exists(join(wsDir, "note.md"))).toBe(false); // 未写入

      // agent 收到「已拒绝」的 ToolMessage 后，最终答复不再要求调用工具
      const msgs = await rt.messages(session.id);
      expect(msgs.some((m) => m.role === "tool" && m.content.includes("拒绝"))).toBe(true);
      const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
      expect(lastAssistant).toBeDefined();
      expect(lastAssistant!.toolCalls ?? []).toHaveLength(0);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});

describe("流式 token 事件", () => {
  it("普通答复按块发出 token，拼接后等于最终内容", async () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const session = rt.createSession();

    const events: ServerEvent[] = [];
    const outcome = await rt.invoke(session.id, "你好", (ev) => events.push(ev));
    expect(outcome.finished).toBe(true);

    const tokens = events
      .filter((e): e is Extract<ServerEvent, { kind: "token" }> => e.kind === "token")
      .map((e) => e.text);
    expect(tokens.length).toBeGreaterThan(0);

    // 流式片段拼起来必须等于最终落库的 assistant 内容
    const msgs = await rt.messages(session.id);
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
    expect(lastAssistant).toBeDefined();
    expect(tokens.join("")).toBe(lastAssistant!.content);
    expect(events.some((e) => e.kind === "done")).toBe(true);
  });

  it("工具调用步骤本身不产出 token，审批后的答复才流式输出", async () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const session = rt.createSession();

    const events: ServerEvent[] = [];
    await rt.invoke(session.id, "帮我记录一下", (ev) => events.push(ev));
    // 第一轮：agent 只产生 tool_calls（mock 不吐文字），不应有 token 事件
    expect(events.some((e) => e.kind === "token")).toBe(false);

    const events2: ServerEvent[] = [];
    const resumed = await rt.resume(session.id, { kind: "tool_approval", allows: [] }, (ev) => events2.push(ev));
    expect(resumed.finished).toBe(true);
    // 第二轮：agent 看到拒绝结果后文字答复，流式输出 token
    expect(events2.some((e) => e.kind === "token")).toBe(true);
  });
});

describe("工具事件（tool 通道）", () => {
  it("批准的工具调用发出 start/end 两个事件", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const events1: ServerEvent[] = [];
      await rt.invoke(session.id, "帮我记录一下", (ev) => events1.push(ev));
      const intr = events1.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      const callId = intr?.action.kind === "tool_approval" ? intr.action.calls[0]!.id : "";

      const events2: ServerEvent[] = [];
      await rt.resume(session.id, { kind: "tool_approval", allows: [callId] }, (ev) => events2.push(ev));

      const tools = events2.filter(
        (e): e is Extract<ServerEvent, { kind: "tool" }> => e.kind === "tool",
      );
      expect(tools).toHaveLength(2); // start + end 各一次
      expect(tools[0]!.payload).toMatchObject({ kind: "start", name: "write_memo", callId });
      expect(tools[1]!.payload).toMatchObject({ kind: "end", name: "write_memo", ok: true });
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});

describe("会话消息读取", () => {
  it("空会话（仅创建未对话）读取消息返回空数组而非抛错", async () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const session = rt.createSession();
    const messages = await rt.messages(session.id);
    expect(messages).toEqual([]);
  });

  it("首条消息自动成为会话标题", async () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const session = rt.createSession();
    await rt.invoke(session.id, "帮我记录一下", () => {});
    const { meta } = await rt.sessionState(session.id);
    expect(meta.title).toBe("帮我记录一下");
  });
});

describe("AskUser 澄清闭环（mock 模型）", () => {
  it("挂起为 ask_user → 回答 → 回答回填并完成", async () => {
    const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
    const session = rt.createSession();

    const events: ServerEvent[] = [];
    const outcome = await rt.invoke(session.id, "帮我询问一下要做什么", (ev) => events.push(ev));
    expect(outcome.finished).toBe(false); // 挂起等回答

    const intr = events.find((e) => e.kind === "interrupt") as
      | Extract<ServerEvent, { kind: "interrupt" }>
      | undefined;
    expect(intr?.action.kind).toBe("ask_user");
    if (intr?.action.kind !== "ask_user") throw new Error("预期 ask_user");
    expect(intr.action.question.length).toBeGreaterThan(0);

    const events2: ServerEvent[] = [];
    const outcome2 = await rt.resume(
      session.id,
      { kind: "ask_user", answer: "按周报格式" },
      (ev) => events2.push(ev),
    );
    expect(outcome2.finished).toBe(true);
    expect(events2.some((e) => e.kind === "done")).toBe(true);

    // 回答以 ToolMessage 回填进对话流
    const msgs = await rt.messages(session.id);
    expect(msgs.some((m) => m.role === "tool" && m.content.includes("按周报格式"))).toBe(true);
  });
});

describe("会话级免审批", () => {
  it("标记免审批后，同会话再次调用同一工具不再挂起", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      // 第一轮：挂起审批 → 批准并标记 write_memo 本会话免审批
      const e1: ServerEvent[] = [];
      const o1 = await rt.invoke(session.id, "帮我记录一下", (ev) => e1.push(ev));
      expect(o1.finished).toBe(false);
      const intr = e1.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      const callId = intr?.action.kind === "tool_approval" ? intr.action.calls[0]!.id : "";
      const o2 = await rt.resume(
        session.id,
        { kind: "tool_approval", allows: [callId], always: ["write_memo"] },
        () => {},
      );
      expect(o2.finished).toBe(true);

      // 第二轮：再次触发 write_memo，应不再挂起、直接执行完成
      const e3: ServerEvent[] = [];
      const o3 = await rt.invoke(session.id, "再帮我记录一下", (ev) => e3.push(ev));
      expect(o3.finished).toBe(true);
      expect(e3.some((e) => e.kind === "interrupt")).toBe(false);
      // 免审批不等于不执行：工具仍应真正跑完
      expect(e3.some((e) => e.kind === "tool" && e.payload.kind === "end" && e.payload.ok)).toBe(true);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});

describe("工作区权限规则（.agent/settings.local.json）", () => {
  it("命中 allow 规则的工具调用直接放行、不挂起", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      await writeAllowRule(wsDir, "Bash(echo hello-from-shell:*)");
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "执行命令", (ev) => events.push(ev));
      expect(outcome.finished).toBe(true);
      expect(events.some((e) => e.kind === "interrupt")).toBe(false);
      const toolEnd = events.find(
        (e): e is Extract<ServerEvent, { kind: "tool" }> =>
          e.kind === "tool" && e.payload.kind === "end",
      );
      if (toolEnd?.kind !== "tool" || toolEnd.payload.kind !== "end") throw new Error("缺少 tool end 事件");
      expect(toolEnd.payload.ok).toBe(true);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it("审批选择「始终允许」（alwaysRules）会把规则写入工作区权限文件，后续不再挂起", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const e1: ServerEvent[] = [];
      const o1 = await rt.invoke(session.id, "执行命令", (ev) => e1.push(ev));
      expect(o1.finished).toBe(false);
      const intr = e1.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      if (intr?.action.kind !== "tool_approval") throw new Error("预期 tool_approval");
      const call = intr.action.calls[0]!;
      expect(call.name).toBe("shell_run");
      expect(call.risk).toBe("high");

      const o2 = await rt.resume(
        session.id,
        {
          kind: "tool_approval",
          allows: [call.id],
          alwaysRules: [{ callId: call.id, rule: "Bash(echo hello-from-shell:*)" }],
        },
        () => {},
      );
      expect(o2.finished).toBe(true);

      const raw = await readFile(join(wsDir, ".agent", "settings.local.json"), "utf8");
      expect(JSON.parse(raw).permissions.allow).toContain("Bash(echo hello-from-shell:*)");

      // 新会话（无会话级免审批）再次触发同一命令，命中文件规则直接执行
      const session2 = rt.createSession(wsDir);
      const e3: ServerEvent[] = [];
      const o3 = await rt.invoke(session2.id, "执行命令", (ev) => e3.push(ev));
      expect(o3.finished).toBe(true);
      expect(e3.some((e) => e.kind === "interrupt")).toBe(false);
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it("file_edit 审批挂起时带上 diff 预览", async () => {
    const wsDir = await mkdtemp(join(tmpdir(), "agent-platform-test-"));
    try {
      await writeFile(join(wsDir, "note.md"), "foo\nbar\n");
      const rt = new AgentRuntime({ ...loadConfig(), provider: "mock" }, { dbPath: ":memory:" });
      const session = rt.createSession(wsDir);

      const events: ServerEvent[] = [];
      const outcome = await rt.invoke(session.id, "编辑文件", (ev) => events.push(ev));
      expect(outcome.finished).toBe(false);
      const intr = events.find((e) => e.kind === "interrupt") as
        | Extract<ServerEvent, { kind: "interrupt" }>
        | undefined;
      if (intr?.action.kind !== "tool_approval") throw new Error("预期 tool_approval");
      const call = intr.action.calls[0]!;
      expect(call.name).toBe("file_edit");
      expect(call.diff).toContain("--- a/note.md");
      expect(call.diff).toContain("-foo");
      expect(call.diff).toContain("+bar");
    } finally {
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});
