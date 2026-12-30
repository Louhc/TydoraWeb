import { createRoot } from "react-dom/client";
import Dashboard from "./dashboard";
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

createRoot(document.getElementById("root")!).render(<Dashboard />);
document.getElementById("boot")?.remove();
