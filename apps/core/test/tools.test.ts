import { describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPublicUrl, resolveInWorkspace } from "../src/tools/sandbox";
import { getTool, listTools } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

describe("sandbox 边界", () => {
  it("拒绝内网/回环/链路本地地址", () => {
    expect(() => assertPublicUrl("http://127.0.0.1/admin")).toThrow();
    expect(() => assertPublicUrl("http://localhost:8080")).toThrow();
    expect(() => assertPublicUrl("http://192.168.1.10/")).toThrow();
    expect(() => assertPublicUrl("http://10.0.0.5")).toThrow();
    expect(() => assertPublicUrl("http://169.254.169.254/latest/meta-data/")).toThrow();
    expect(() => assertPublicUrl("http://[::1]:8080/")).toThrow();
    expect(() => assertPublicUrl("file:///etc/passwd")).toThrow();
  });

  it("允许公网地址", () => {
    expect(() => assertPublicUrl("https://example.com/path")).not.toThrow();
  });

  it("路径解析不允许逃逸工作区", () => {
    const ws = join(tmpdir(), "ws");
    expect(resolveInWorkspace(ws, "a.txt")).toBe(join(ws, "a.txt"));
    expect(resolveInWorkspace(ws, "sub/./b.txt")).toBe(join(ws, "sub", "b.txt"));
    expect(() => resolveInWorkspace(ws, "../secret.txt")).toThrow();
    expect(() => resolveInWorkspace(ws, "sub/../../secret.txt")).toThrow();
  });
});

describe("工具注册表", () => {
  it("内置工具已注册", () => {
    const names = listTools().map((t) => t.name).sort();
    expect(names).toContain("web_fetch");
    expect(names).toContain("write_memo");
    expect(getTool("write_memo")?.risk).toBe("medium");
    expect(getTool("web_fetch")?.risk).toBe("low");
  });
});