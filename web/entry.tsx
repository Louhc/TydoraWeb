import { createRoot } from "react-dom/client";
import Dashboard from "./dashboard";
import { CODE_THEME_VARS } from "./web-editor";
import "./tw.css";
import "@/themes.css";
import "@/global.css";
import "@/Editor/theme.css";
import "@/wikilink/WikiLink.css";
import "@/wikilink/WikiLinkAutocomplete.css";
import "@/tags/Tag.css";
import "@/tags/TagAutocomplete.css";
import "katex/dist/katex.min.css";
import "./web.css";

// 本机黑黄主题（themes.css [data-theme="black-yellow"]）✓
document.documentElement.dataset.theme = "black-yellow";
document.documentElement.style.colorScheme = "dark";
for (const [k, v] of Object.entries(CODE_THEME_VARS)) document.documentElement.style.setProperty(k, v);

createRoot(document.getElementById("root")!).render(<Dashboard />);
