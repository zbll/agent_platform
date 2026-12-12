import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "agent-platform-theme";

function storedPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {
    // localStorage 不可用时按系统主题
  }
  return "system";
}

/**
 * 主题偏好（浅色 / 深色 / 跟随系统）。
 * 写入 localStorage，并同步 `<html>` 的 `dark` 类与 `color-scheme`；
 * 跟随系统时监听 `prefers-color-scheme` 变化。
 */
export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(storedPreference);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = preference === "dark" || (preference === "system" && media.matches);
      const root = document.documentElement;
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
    };
    apply();
    try {
      localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // ignore
    }
    if (preference !== "system") return undefined;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preference]);

  const set = useCallback((p: ThemePreference) => setPreference(p), []);
  return { preference, setPreference: set };
}
