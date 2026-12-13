import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { assertPublicUrl, isBlockedIp, resolveInWorkspace } from "../src/tools/sandbox";
import { getTool, listTools } from "../src/tools/registry";
// 副作用导入：注册内置工具
import "../src/tools/registerBuiltins";

// Windows 上创建符号链接可能需要开发者模式；无法创建时跳过相关用例。
async function trySymlink(target: string, path: string, dir: boolean): Promise<boolean> {
  try {
    await symlink(target, path, dir && process.platform === "win32" ? "junction" : dir ? "dir" : "file");
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES" || code === "UNKNOWN") return false;
    throw err;
  }
}

describe("sandbox 边界", () => {
  it("拒绝内网/回环/链路本地地址", async () => {
    await expect(assertPublicUrl("http://127.0.0.1/admin")).rejects.toThrow();
    await expect(assertPublicUrl("http://localhost:8080")).rejects.toThrow();
    await expect(assertPublicUrl("http://foo.localhost")).rejects.toThrow();
    await expect(assertPublicUrl("http://192.168.1.10/")).rejects.toThrow();
    await expect(assertPublicUrl("http://10.0.0.5")).rejects.toThrow();
    await expect(assertPublicUrl("http://100.64.0.1/")).rejects.toThrow();
    await expect(assertPublicUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow();
    await expect(assertPublicUrl("http://[::1]:8080/")).rejects.toThrow();
    await expect(assertPublicUrl("http://[::ffff:127.0.0.1]/")).rejects.toThrow();
    await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow();
  });

  it("允许公网 IP 地址", async () => {
    await expect(assertPublicUrl("https://93.184.216.34/path")).resolves.toBeUndefined();
    await expect(assertPublicUrl("http://[2606:4700:4700::1111]/")).resolves.toBeUndefined();
  });

  it("IP 保留段判定覆盖 IPv4 / IPv6", () => {
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("100.64.0.1")).toBe(true);
    expect(isBlockedIp("192.0.2.1")).toBe(true);
    expect(isBlockedIp("::1")).toBe(true);
    expect(isBlockedIp("::ffff:10.0.0.1")).toBe(true);
    expect(isBlockedIp("fe80::1")).toBe(true);
    expect(isBlockedIp("fd00::1")).toBe(true);
    expect(isBlockedIp("2001:db8::1")).toBe(true);
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIp("not-an-ip")).toBe(true);
  });

  it("路径解析不允许逃逸工作区", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-sandbox-"));
    const realWs = await realpath(ws);
    try {
      expect(resolveInWorkspace(ws, "a.txt")).toBe(join(realWs, "a.txt"));
      expect(resolveInWorkspace(ws, "sub/./b.txt")).toBe(join(realWs, "sub", "b.txt"));
      expect(() => resolveInWorkspace(ws, "../secret.txt")).toThrow();
      expect(() => resolveInWorkspace(ws, "sub/../../secret.txt")).toThrow();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("拒绝工作区内指向外部的符号链接", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-sandbox-"));
    const outside = await mkdtemp(join(tmpdir(), "ap-outside-"));
    const realOutside = await realpath(outside);
    try {
      await writeFile(join(outside, "secret.txt"), "secret");
      if (!(await trySymlink(realOutside, join(ws, "link"), true))) return;

      expect(() => resolveInWorkspace(ws, "link/secret.txt")).toThrow(/超出工作区边界/);
      expect(() => resolveInWorkspace(ws, "link/new.txt")).toThrow(/超出工作区边界/);
    } finally {
      await rm(ws, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  }, 15_000);

  it("拒绝悬空符号链接，允许指向工作区内的链接", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-sandbox-"));
    const realWs = await realpath(ws);
    try {
      await mkdir(join(ws, "real"));
      if (!(await trySymlink(join(realWs, "real"), join(ws, "alias"), true))) return;
      expect(resolveInWorkspace(ws, "alias/a.txt")).toBe(join(realWs, "real", "a.txt"));

      if (!(await trySymlink(join(realWs, "missing.txt"), join(ws, "dangling.txt"), false))) return;
      expect(() => resolveInWorkspace(ws, "dangling.txt")).toThrow(/符号链接/);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  }, 15_000);
});

describe("工具注册表", () => {
  it("内置工具已注册", () => {
    const names = listTools().map((t) => t.name).sort();
    expect(names).toContain("web_fetch");
    expect(names).toContain("web_search");
    expect(names).toContain("write_memo");
    expect(names).toContain("file_list");
    expect(names).toContain("file_read");
    expect(names).toContain("doc_read");
    expect(names).toContain("doc_transform");
    expect(getTool("write_memo")?.risk).toBe("medium");
    expect(getTool("web_fetch")?.risk).toBe("low");
    expect(getTool("web_search")?.risk).toBe("low");
    expect(getTool("doc_read")?.risk).toBe("low");
    expect(getTool("doc_transform")?.risk).toBe("medium");
    expect(getTool("file_read")?.risk).toBe("medium");
  });
});

describe("文件与文档工具", () => {
  const run = (name: string, args: unknown, ws: string) => getTool(name)!.run(args, { workspace: ws });

  it("file_list 列出目录结构与文件大小", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-tools-"));
    try {
      await writeFile(join(ws, "a.txt"), "hello");
      await mkdir(join(ws, "sub"));
      const res = (await run("file_list", {}, ws)) as {
        items: { name: string; isDir: boolean; size: number }[];
      };
      const names = res.items.map((i) => i.name);
      expect(names).toContain("a.txt");
      expect(names).toContain("sub");
      expect(res.items.find((i) => i.name === "a.txt")?.size).toBe(5);
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("file_read 读取内容、支持截断、拒绝越界", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-tools-"));
    try {
      await writeFile(join(ws, "a.txt"), "你好 world");
      const full = (await run("file_read", { path: "a.txt" }, ws)) as {
        content: string;
        truncated: boolean;
      };
      expect(full.content).toBe("你好 world");
      const short = (await run("file_read", { path: "a.txt", maxBytes: 4 }, ws)) as {
        truncated: boolean;
      };
      expect(short.truncated).toBe(true);
      await expect(run("file_read", { path: "../secret.txt" }, ws)).rejects.toThrow();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("doc_read 抽取 txt/docx/xlsx/pptx 文本，拒绝不支持的格式", async () => {
    const ws = await mkdtemp(join(tmpdir(), "ap-tools-"));
    try {
      await writeFile(join(ws, "note.txt"), "纯文本内容");
      const t = (await run("doc_read", { path: "note.txt" }, ws)) as { format: string; text: string };
      expect(t.format).toBe("txt");
      expect(t.text).toBe("纯文本内容");

      // 用 jszip 现场构造最小 docx，跑通 mammoth 管线
      const docx = new JSZip();
      docx.file(
        "_rels/.rels",
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      );
      docx.file(
        "word/document.xml",
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hello docx</w:t></w:r></w:p></w:body></w:document>',
      );
      await writeFile(join(ws, "a.docx"), Buffer.from(await docx.generateAsync({ type: "nodebuffer" })));
      const d = (await run("doc_read", { path: "a.docx" }, ws)) as { format: string; text: string };
      expect(d.format).toBe("docx");
      expect(d.text).toContain("hello docx");

      // xlsx：最小工作簿，走 read-excel-file/universal（v9 无根导出）
      const xlsx = new JSZip();
      xlsx.file(
        "[Content_Types].xml",
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      );
      xlsx.file(
        "_rels/.rels",
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      );
      xlsx.file(
        "xl/workbook.xml",
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      );
      xlsx.file(
        "xl/_rels/workbook.xml.rels",
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      );
      xlsx.file(
        "xl/worksheets/sheet1.xml",
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>姓名</t></is></c><c r="B1" t="inlineStr"><is><t>分数</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>张三</t></is></c><c r="B2"><v>90</v></c></row></sheetData></worksheet>',
      );
      await writeFile(join(ws, "c.xlsx"), Buffer.from(await xlsx.generateAsync({ type: "nodebuffer" })));
      const x = (await run("doc_read", { path: "c.xlsx" }, ws)) as { format: string; text: string };
      expect(x.format).toBe("xlsx");
      expect(x.text).toContain("姓名");
      expect(x.text).toContain("张三");
      expect(x.text).toContain("90");

      // pptx：jszip + <a:t> 正则抽取
      const pptx = new JSZip();
      pptx.file(
        "ppt/slides/slide1.xml",
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:txBody><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>hi pptx</a:t></a:r></a:p></p:txBody></p:sld>',
      );
      await writeFile(join(ws, "b.pptx"), Buffer.from(await pptx.generateAsync({ type: "nodebuffer" })));
      const p = (await run("doc_read", { path: "b.pptx" }, ws)) as { format: string; text: string };
      expect(p.format).toBe("pptx");
      expect(p.text).toContain("hi pptx");

      await writeFile(join(ws, "x.exe"), "MZ bin");
      await expect(run("doc_read", { path: "x.exe" }, ws)).rejects.toThrow(/暂不支持/);
      await expect(run("doc_read", { path: "missing.pdf" }, ws)).rejects.toThrow();
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});