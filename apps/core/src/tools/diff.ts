// 行级 unified diff 生成器（无第三方依赖）。
//
// 使用最长公共子序列（LCS）动态规划求行级编辑脚本，输出标准 unified diff：
// `--- a/path` / `+++ b/path` / `@@ -oldStart,oldCount +newStart,newCount @@`，
// 上下文 3 行，行前缀 ` `（未变）/ `-`（删除）/ `+`（新增）。
//
// 超大输入（行数乘积超过阈值）退化为「整文件替换」的粗 diff，避免 O(n·m) 卡死。

const CONTEXT_LINES = 3;
const MAX_CELLS = 4_000_000;

export interface DiffResult {
  /** unified diff 文本；新旧完全相同返回空串。 */
  diff: string;
  /** 新增行数。 */
  additions: number;
  /** 删除行数。 */
  deletions: number;
}

type Op = { kind: "eq" | "del" | "ins"; line: string; oldIndex?: number; newIndex?: number };

/**
 * 计算两份文本的行级 unified diff。
 *
 * @param oldText 修改前文本。
 * @param newText 修改后文本。
 * @param path 展示用文件路径（diff 头部的 a/ b/ 前缀之后部分）。
 * @returns diff 文本与增删计数。
 */
export function unifiedDiff(oldText: string, newText: string, path: string): DiffResult {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  const ops = buildOps(oldLines, newLines);
  const additions = ops.filter((o) => o.kind === "ins").length;
  const deletions = ops.filter((o) => o.kind === "del").length;
  if (additions === 0 && deletions === 0) return { diff: "", additions: 0, deletions: 0 };

  const hunks = buildHunks(ops);
  const header = `--- a/${path}\n+++ b/${path}\n`;
  return { diff: header + hunks.join(""), additions, deletions };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function buildOps(oldLines: string[], newLines: string[]): Op[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n * m > MAX_CELLS) {
    // 超阈值退化：整段删除旧 + 整段新增新。
    return [
      ...oldLines.map((line, i): Op => ({ kind: "del", line, oldIndex: i })),
      ...newLines.map((line, i): Op => ({ kind: "ins", line, newIndex: i })),
    ];
  }
  // LCS DP：dp[i][j] = old[i..] 与 new[j..] 的最长公共子序列长度。
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] =
        oldLines[i] === newLines[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ kind: "eq", line: oldLines[i]!, oldIndex: i, newIndex: j });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      ops.push({ kind: "del", line: oldLines[i]!, oldIndex: i });
      i++;
    } else {
      ops.push({ kind: "ins", line: newLines[j]!, newIndex: j });
      j++;
    }
  }
  while (i < n) {
    ops.push({ kind: "del", line: oldLines[i]!, oldIndex: i });
    i++;
  }
  while (j < m) {
    ops.push({ kind: "ins", line: newLines[j]!, newIndex: j });
    j++;
  }
  return ops;
}

/** 把编辑脚本切成相邻变更块 + 上下文，输出 hunk 文本。 */
function buildHunks(ops: Op[]): string[] {
  const changeIdx: number[] = [];
  for (let k = 0; k < ops.length; k++) if (ops[k]!.kind !== "eq") changeIdx.push(k);
  if (changeIdx.length === 0) return [];

  // 相邻变更块之间的等长区间若 ≤ 2*CONTEXT 则合并同一 hunk。
  const ranges: Array<[number, number]> = [];
  let start = Math.max(0, changeIdx[0]! - CONTEXT_LINES);
  let end = Math.min(ops.length - 1, changeIdx[0]! + CONTEXT_LINES);
  for (const idx of changeIdx.slice(1)) {
    const s = Math.max(0, idx - CONTEXT_LINES);
    const e = Math.min(ops.length - 1, idx + CONTEXT_LINES);
    if (s <= end + 1) end = e;
    else {
      ranges.push([start, end]);
      start = s;
      end = e;
    }
  }
  ranges.push([start, end]);

  const hunks: string[] = [];
  for (const [s, e] of ranges) {
    const slice = ops.slice(s, e + 1);
    let oldCount = 0;
    let newCount = 0;
    let firstOld: number | undefined;
    let firstNew: number | undefined;
    // 该 hunk 之前已消耗的旧/新行数（用于纯增/纯删时另一侧起点）。
    let beforeOld = 0;
    let beforeNew = 0;
    for (let k = 0; k < s; k++) {
      if (ops[k]!.kind !== "ins") beforeOld++;
      if (ops[k]!.kind !== "del") beforeNew++;
    }
    for (const o of slice) {
      if (o.kind !== "ins") {
        firstOld ??= o.oldIndex;
        oldCount++;
      }
      if (o.kind !== "del") {
        firstNew ??= o.newIndex;
        newCount++;
      }
    }
    const oldStart = (oldCount > 0 ? firstOld! : beforeOld) + 1;
    const newStart = (newCount > 0 ? firstNew! : beforeNew) + 1;
    const lines = slice
      .map((o) => `${o.kind === "eq" ? " " : o.kind === "del" ? "-" : "+"}${o.line}`)
      .join("\n");
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n${lines}\n`);
  }
  return hunks;
}
