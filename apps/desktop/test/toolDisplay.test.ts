import { describe, expect, test } from "bun:test";
import {
  aggregateToolStatus,
  formatJson,
  statusFromResult,
  summarizeArgs,
  toolLabel,
} from "@/lib/toolDisplay";

describe("toolLabel", () => {
  test("内置工具返回中文名", () => {
    expect(toolLabel("web_fetch")).toBe("抓取网页");
    expect(toolLabel("write_memo")).toBe("写入文件");
  });

  test("未知工具原样返回", () => {
    expect(toolLabel("echo_echo")).toBe("echo_echo");
  });
});

describe("statusFromResult", () => {
  test("ask_user 视为已回答", () => {
    expect(statusFromResult("ask_user", "任意文本")).toBe("answered");
  });

  test("失败与拒绝按前缀识别", () => {
    expect(statusFromResult("web_fetch", "执行失败: timeout")).toBe("failed");
    expect(statusFromResult("web_fetch", "工具不存在: x")).toBe("failed");
    expect(statusFromResult("web_fetch", "用户拒绝了工具调用")).toBe("denied");
  });

  test("其余视为成功", () => {
    expect(statusFromResult("web_fetch", "hello")).toBe("success");
  });
});

describe("aggregateToolStatus", () => {
  test("失败优先级最高", () => {
    expect(aggregateToolStatus(["success", "failed", "running"])).toBe("failed");
  });

  test("运行中优先于拒绝与无结果", () => {
    expect(aggregateToolStatus(["denied", "running", "pending"])).toBe("running");
  });

  test("全部已回答时聚合为已回答", () => {
    expect(aggregateToolStatus(["answered", "answered"])).toBe("answered");
  });

  test("空列表按成功处理", () => {
    expect(aggregateToolStatus([])).toBe("success");
  });
});

describe("summarizeArgs", () => {
  test("优先展示关键字段", () => {
    expect(summarizeArgs(JSON.stringify({ path: "/tmp/a.txt", content: "x" }))).toBe("/tmp/a.txt");
    expect(summarizeArgs(JSON.stringify({ url: "https://example.com" }))).toBe(
      "https://example.com",
    );
  });

  test("超长值截断到 100 字符", () => {
    const long = "a".repeat(150);
    const summary = summarizeArgs(JSON.stringify({ content: long }));
    expect(summary.length).toBe(101);
    expect(summary.endsWith("…")).toBe(true);
  });

  test("非 JSON 按纯文本截断", () => {
    expect(summarizeArgs("not json")).toBe("not json");
    expect(summarizeArgs("   ")).toBe("无参数");
  });

  test("无关键字段时拼接前两个标量", () => {
    expect(summarizeArgs(JSON.stringify({ a: 1, b: "x", c: true }))).toBe("a=1 · b=x");
  });

  test("只剩嵌套字段时列出键名", () => {
    expect(summarizeArgs(JSON.stringify({ a: { b: 1 } }))).toBe("a");
    expect(summarizeArgs("{}")).toBe("无参数");
  });
});

describe("formatJson", () => {
  test("合法 JSON 美化输出", () => {
    expect(formatJson('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  test("非法 JSON 原样返回", () => {
    expect(formatJson("plain text")).toBe("plain text");
  });
});
