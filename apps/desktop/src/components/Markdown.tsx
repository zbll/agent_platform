import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** 整段内容本身是 JSON 时按代码块展示（Markdown 会把换行折叠掉，原文反而看不清）。 */
function prettyJson(text: string): string | undefined {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return undefined;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return undefined;
  }
}

/** Markdown 渲染（GFM：表格、删除线、任务列表）。样式见 index.css 的 `.markdown`。 */
export function Markdown({ text }: { text: string }) {
  const json = prettyJson(text);
  if (json) {
    return (
      <pre className="max-h-80 overflow-auto rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">
        {json}
      </pre>
    );
  }
  return (
    <div className="markdown min-w-0 text-sm leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, title, children }) => (
            <a href={href} title={title} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="markdown-table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
