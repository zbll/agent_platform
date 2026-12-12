import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Vite 配置（前端开发期运行在浏览器，直连 core 的 WS）。
 * - `@` 别名指向 src，与 tsconfig paths 一一对应（shadcn/ui 约定）；
 * - Tailwind v4 用官方 vite 插件（不再需要 postcss 配置）；
 * - 开发端口固定 5173；打包产物供 M3 结束时的 Tauri 壳挂载。
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  // 桌面壳按 devUrl 固定等 5173；端口被占时直接失败，避免 Tauri 连到错误端口。
  server: { port: 5173, strictPort: true },
});
