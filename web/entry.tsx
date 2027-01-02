import { createRoot } from "react-dom/client";
import Dashboard from "./dashboard";
import { CLIENT_BUILD_ID } from "./api/notesApi";
import { applyThemeToDocument, loadStoredTheme } from "./state/useTheme";
import { installViewportLock } from "./state/viewportLock";
import "./tw-input.css";
import "katex/dist/katex.min.css";
import "@/themes.css";
import "@/Editor/theme.css";
import "@/wikilink/WikiLink.css";
import "@/wikilink/WikiLinkAutocomplete.css";
import "./web.css";
import "./features/paper/paper.css";
import "./features/frontmatter/frontmatter-dashboard.css";
import "./features/slides/slides-editor.css";

// 首帧同步套用持久化的主题（默认黑黄），并锁定 iPadOS Visual Viewport
applyThemeToDocument(loadStoredTheme());
installViewportLock();

// 生产环境立即注册 Service Worker 并申请持久化存储（支持 iPad / 桌面 PWA 离线启动）
// 注意：Vite ES Module 为延迟执行，执行到此处时 document.readyState 常已为 "complete"，
// 若仅挂在 window load 事件上会漏注册，故直接注册。
if (typeof window !== "undefined" && CLIENT_BUILD_ID !== "dev") {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("./sw.js", { scope: "./" })
      .then((reg) => {
        void reg.update().catch(() => {});
      })
      .catch(() => {
        // 非 HTTPS 或浏览器禁用 SW 时静默降级
      });
  }
  navigator.storage?.persist?.().catch(() => {});
}

createRoot(document.getElementById("root")!).render(<Dashboard />);
document.getElementById("boot")?.remove();
