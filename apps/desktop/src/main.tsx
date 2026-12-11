import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// Tailwind v4 + shadcn 主题样式必须进模块图，Vite 才会注入。
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);