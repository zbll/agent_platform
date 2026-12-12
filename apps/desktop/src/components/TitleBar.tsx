import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Copy, MessageSquare, Minus, Square, X } from "lucide-react";
import { cn } from "@/lib/utils";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// 调用 Tauri 窗口 API（动态 import，浏览器 dev 下不加载）。
async function windowAction(action: "minimize" | "toggleMaximize" | "close") {
  if (!inTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  await win[action]();
}

/**
 * 自绘标题栏：桌面壳内可拖动、双击最大化，提供最小化/最大化/关闭；浏览器 dev 只显示品牌栏。
 */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!inTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const sync = async () => setMaximized(await win.isMaximized());
      await sync();
      const un = await win.onResized(() => void sync());
      if (disposed) un();
      else unlisten = un;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return (
    <header className="flex h-9 shrink-0 select-none items-center border-b bg-background">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 拖动区域双击最大化是桌面端惯例，键盘用户使用右侧窗口按钮 */}
      <div
        data-tauri-drag-region
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-3"
        onDoubleClick={() => void windowAction("toggleMaximize")}
      >
        <span className="grid size-5 shrink-0 place-items-center rounded bg-gradient-to-br from-indigo-500 to-sky-500 text-white">
          <MessageSquare className="size-3" />
        </span>
        <span data-tauri-drag-region className="truncate text-xs font-medium text-muted-foreground">
          Agent Platform
        </span>
      </div>

      {inTauri && (
        <div className="flex shrink-0 items-center">
          <WindowButton label="最小化" onClick={() => void windowAction("minimize")}>
            <Minus className="size-3.5" />
          </WindowButton>
          <WindowButton
            label={maximized ? "还原" : "最大化"}
            onClick={() => void windowAction("toggleMaximize")}
          >
            {maximized ? <Copy className="size-3" /> : <Square className="size-3" />}
          </WindowButton>
          <WindowButton
            label="关闭"
            danger
            onClick={() => void windowAction("close")}
          >
            <X className="size-4" />
          </WindowButton>
        </div>
      )}
    </header>
  );
}

function WindowButton({
  label,
  danger,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "grid h-9 w-11 place-items-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        danger && "hover:bg-red-600 hover:text-white",
      )}
    >
      {children}
    </button>
  );
}
