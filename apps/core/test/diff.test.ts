import { describe, expect, it } from "bun:test";

import { unifiedDiff } from "../src/tools/diff";

describe("unified diff 生成器", () => {
  it("相同文本返回空 diff", () => {
    expect(unifiedDiff("a\nb\n", "a\nb\n", "f.txt")).toEqual({ diff: "", additions: 0, deletions: 0 });
  });

  it("中间替换带上下文", () => {
    const { diff, additions, deletions } = unifiedDiff(
      "a\nb\nc\nd\ne\nf\ng\nh\ni\n",
      "a\nb\nc\nd\ne\nf\ng\nh\nX\ni\n",
      "f.txt",
    );
    expect(additions).toBe(1);
    expect(deletions).toBe(0);
    expect(diff).toContain("--- a/f.txt\n+++ b/f.txt\n");
    expect(diff).toContain("@@ -6,4 +6,5 @@\n");
    expect(diff).toContain("+X\n");
    // 上下文 3 行：f/g/h
    expect(diff.split("\n").filter((l) => l.startsWith(" ")).length).toBe(4);
  });

  it("删除一行", () => {
    const { diff, additions, deletions } = unifiedDiff("a\nb\nc\n", "a\nc\n", "f.txt");
    expect(additions).toBe(0);
    expect(deletions).toBe(1);
    expect(diff).toContain("@@ -1,3 +1,2 @@\n a\n-b\n c\n");
  });

  it("末尾新增一行", () => {
    const { diff } = unifiedDiff("a\nb\nc\n", "a\nb\nc\nnew\n", "f.txt");
    expect(diff).toContain("@@ -1,3 +1,4 @@\n a\n b\n c\n+new\n");
  });

  it("多处变更分成多个 hunk", () => {
    const oldText = `${Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n")}\n`;
    const newText = oldText
      .replace("l1\n", "L1\n")
      .replace("l15\n", "L15\n");
    const { diff, additions, deletions } = unifiedDiff(oldText, newText, "f.txt");
    expect(additions).toBe(2);
    expect(deletions).toBe(2);
    expect(diff.match(/^@@/gm)?.length).toBe(2);
  });

  it("首部新增行（oldCount=0 时 oldStart 为 1）", () => {
    const { diff } = unifiedDiff("b\n", "a\nb\n", "f.txt");
    expect(diff).toContain("@@ -1,1 +1,2 @@");
    expect(diff).toContain("+a\n");
  });
});
