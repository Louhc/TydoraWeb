// 导出相关的 DOM / CSS 工具函数（纯 Web 版：已剥离 Tauri 依赖与 1.29MB 废图）
import { ensureExportTypographyStyle, materializeRubyReadings } from "./export-typography";

/** 收集当前页面所有同源样式表的 CSS 文本（用于自包含 HTML 导出） */
export function collectDocumentCSS(): string {
  let css = "";
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        css += rule.cssText + "\n";
      }
    } catch {
      // 跨域样式表无法读取，跳过
    }
  }
  return css;
}

/** 等待单个 <img> 加载完成（load/error），超时兜底，避免图片未就绪导致测量/渲染异常 */
function waitForImageLoad(img: HTMLImageElement, timeoutMs = 10000): Promise<void> {
  return new Promise((resolve) => {
    if (img.complete) {
      resolve();
      return;
    }
    const timer = window.setTimeout(done, timeoutMs);
    function done() {
      window.clearTimeout(timer);
      img.removeEventListener("load", done);
      img.removeEventListener("error", done);
      resolve();
    }
    img.addEventListener("load", done);
    img.addEventListener("error", done);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export interface InlineImagesOptions {
  /**
   * 可选：将跨域外链图片 URL 改写为同源代理地址，供未来接入 `/api/proxy-image` 时使用。
   * 例如：`(url) => \`/api/proxy-image?url=\${encodeURIComponent(url)}\``
   */
  proxyRemoteUrl?: (url: string) => string;
}

/**
 * 将导出内容中的图片内联为 data: URI，使其自包含。
 * - 已是 data: URI：直接跳过
 * - 同源相对路径 / 资源路径：通过浏览器 fetch 转为 data: URI
 * - http(s) 外链图片：暂时通过普通浏览器 fetch 加载；若遇目标站点未开 CORS，
 *   后续可通过 `options.proxyRemoteUrl` 接入同源后端代理接口（如 `/api/proxy-image`）。
 */
export async function inlineImages(
  root: HTMLElement,
  options?: InlineImagesOptions,
): Promise<void> {
  const imgs = Array.from(root.querySelectorAll("img"));
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute("src") || "";
      if (!src || src.startsWith("data:")) return;
      try {
        const isRemote = src.startsWith("http://") || src.startsWith("https://");
        // 外链图片预留同源代理接口，未配置时回退普通 fetch
        const fetchUrl = isRemote && options?.proxyRemoteUrl ? options.proxyRemoteUrl(src) : src;
        const response = await fetch(fetchUrl, isRemote ? { mode: "cors" } : undefined);
        if (response.ok) {
          const blob = await response.blob();
          img.src = await blobToDataUrl(blob);
        }
        // 设置 data URL 后等待图片真正加载完成，确保后续分页测量 / 渲染时图片已就绪（高度非 0）
        await waitForImageLoad(img);
      } catch (e) {
        console.warn("[export] 内联图片失败:", { src }, e);
      }
    }),
  );
}

/**
 * 把 mermaid 的 <svg> 栅格化为 PNG <img>（小红书导出等场景使用）。
 */
export async function rasterizeMermaidSvgsForDocx(root: HTMLElement): Promise<void> {
  const nodes = Array.from(
    root.querySelectorAll("[data-type='mermaid'], .mermaid-node"),
  ) as HTMLElement[];
  for (const node of nodes) {
    const svg = node.querySelector(".mermaid-preview svg") as SVGSVGElement | null;
    if (!svg) continue;
    try {
      const { dataUrl, width, height } = await svgToPngDataUrl(svg);
      node.innerHTML = "";
      const img = document.createElement("img");
      img.src = dataUrl;
      img.alt = "diagram";
      img.setAttribute("width", String(width));
      img.setAttribute("height", String(height));
      img.style.maxWidth = "100%";
      img.style.height = "auto";
      img.style.display = "block";
      img.style.margin = "0 auto";
      node.setAttribute("data-type", "mermaid");
      node.style.textAlign = "center";
      node.style.padding = "12px 0";
      node.appendChild(img);
    } catch (e) {
      console.warn("[export] mermaid svg 栅格化失败:", e);
    }
  }
}

function svgToPngDataUrl(svg: SVGSVGElement): Promise<{ dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const xml = new XMLSerializer().serializeToString(svg);
    const svg64 = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      let w = 0;
      let h = 0;

      const vb = svg.viewBox.baseVal;
      if (vb && vb.width && vb.height) {
        w = vb.width;
        h = vb.height;
      }

      if ((!w || !h) && svg.getBBox) {
        try {
          const bbox = svg.getBBox();
          if (bbox.width && bbox.height) {
            w = bbox.width;
            h = bbox.height;
          }
        } catch {
          // ignore
        }
      }

      if (!w) w = svg.width.baseVal.value || svg.clientWidth || img.naturalWidth || 600;
      if (!h) h = svg.height.baseVal.value || svg.clientHeight || img.naturalHeight || 400;

      if (!w || !h) {
        const rect = svg.getBoundingClientRect();
        w = rect.width || w || 600;
        h = rect.height || h || 400;
      }

      const MAX_PNG_WIDTH = 2400;
      if (w > MAX_PNG_WIDTH) {
        h = Math.round((h * MAX_PNG_WIDTH) / w);
        w = MAX_PNG_WIDTH;
      }

      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(w * scale);
      canvas.height = Math.ceil(h * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return reject(new Error("无法创建 canvas 上下文"));
      ctx.scale(scale, scale);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve({
        dataUrl: canvas.toDataURL("image/png"),
        width: Math.ceil(w),
        height: Math.ceil(h),
      });
    };
    img.onerror = () => reject(new Error("SVG 加载失败"));
    img.src = svg64;
  });
}

/**
 * 创建导出文件顶部的 header：左侧文件名，右侧「创作于 Tydora」品牌角标
 */
function createExportHeader(title?: string): HTMLElement {
  const header = document.createElement("div");
  header.className = "export-app-header";
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
    paddingBottom: "12px",
    marginBottom: "18px",
    borderBottom: "1px solid var(--border, #e5e7eb)",
  } as CSSStyleDeclaration);

  if (title) {
    const name = document.createElement("span");
    name.className = "export-header-title";
    name.textContent = title;
    Object.assign(name.style, {
      flex: "1",
      minWidth: "0",
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
      fontSize: "14px",
      fontWeight: "500",
      color: "var(--text-primary, #1f2330)",
    } as CSSStyleDeclaration);
    header.appendChild(name);
  }

  const brand = document.createElement("span");
  brand.style.cssText =
    "display:flex;align-items:center;gap:6px;flex-shrink:0;";
  brand.innerHTML = `<span style="font-size:14px;font-weight:400;color:var(--text-secondary, #8a8f9c);letter-spacing:0.5px;">创作于 Tydora</span>`;
  header.appendChild(brand);
  return header;
}

/**
 * 把从编辑器克隆来的内容元素清理后挂到屏幕外容器，保证布局正常（供栅格化/导出）。
 * 返回容器与清理函数。
 */
export function prepareExportElement(
  raw: HTMLElement,
  themeName: string,
  forceLightTheme = false,
  title?: string,
): { container: HTMLElement; cleanup: () => void } {
  raw.removeAttribute("contenteditable");
  raw.classList.add("tiptap-export-content");
  raw
    .querySelectorAll(
      ".mermaid-toolbar, .mermaid-source, .code-block-toolbar, .bullet-list-mindmap-icon, " +
        ".image-resize-handle, .image-hover-toolbar, .image-source-editor, " +
        ".column-resize-handle",
    )
    .forEach((el) => el.remove());
  raw
    .querySelectorAll(".ProseMirror-selectednode, .has-focus, .cm-editor, .selectedCell")
    .forEach((el) => el.classList.remove("ProseMirror-selectednode", "has-focus", "selectedCell"));
  raw
    .querySelectorAll(".bullet-list-mindmap-heading, .bullet-list-mindmap-list-container")
    .forEach((el) => el.classList.remove("bullet-list-mindmap-heading", "bullet-list-mindmap-list-container"));

  ensureExportTypographyStyle();
  materializeRubyReadings(raw);

  const container = document.createElement("div");
  container.className = "tiptap-export-container";
  const exportTheme = forceLightTheme ? "white" : themeName;
  Object.assign(container.style, {
    position: "absolute",
    left: "-9999px",
    top: "0",
    width: "820px",
    padding: "16px 48px 48px 48px",
    boxSizing: "border-box",
    background: forceLightTheme ? "#ffffff" : "var(--bg-primary, #ffffff)",
    color: forceLightTheme ? "#1e293b" : "var(--text-primary, #1f2330)",
    fontFamily: "var(--editor-font, sans-serif)",
  } as CSSStyleDeclaration);
  container.setAttribute("data-theme", exportTheme);

  const header = createExportHeader(title);
  raw.insertBefore(header, raw.firstChild);

  container.appendChild(raw);
  document.body.appendChild(container);

  const cleanup = () => {
    container.remove();
  };
  return { container, cleanup };
}

/** 取导出容器/内容的背景色 */
export function getExportBackgroundColor(el: HTMLElement): string {
  const bg = getComputedStyle(el).backgroundColor;
  return bg && bg !== "rgba(0, 0, 0, 0)" ? bg : "#ffffff";
}

/** 圆角空白复选框 SVG */
function uncheckedCheckboxSvg(): string {
  return `<svg width="18" height="18" viewBox="0 0 18 18" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <circle cx="9" cy="9" r="8" fill="none" stroke="#c0c0c0" stroke-width="2"/>
  </svg>`;
}

/** 圆角选中复选框 SVG（绿色背景 + 白色勾号） */
function checkedCheckboxSvg(): string {
  return `<svg width="18" height="18" viewBox="0 0 18 18" style="display:inline-block;vertical-align:middle;flex-shrink:0;">
    <circle cx="9" cy="9" r="9" fill="#5b8c5a" stroke="#5b8c5a" stroke-width="2"/>
    <polyline points="5,9 8,12 13,6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

/**
 * 将任务列表中所有 <input type="checkbox"> 替换为 SVG 图标，保证导出栅格化一致。
 */
export function replaceTaskCheckboxesWithSvg(root: HTMLElement): number {
  const checkboxes = root.querySelectorAll<HTMLInputElement>(
    "ul[data-type='taskList'] li > label input[type='checkbox']",
  );
  let count = 0;
  checkboxes.forEach((cb) => {
    const isChecked = cb.checked;
    const label = cb.parentElement;
    const wrapper = document.createElement("span");
    wrapper.style.cssText = "display:inline-flex;align-items:center;line-height:1;";
    wrapper.className = "export-checkbox-svg";
    wrapper.innerHTML = isChecked ? checkedCheckboxSvg() : uncheckedCheckboxSvg();
    cb.replaceWith(wrapper);
    if (label) {
      label.querySelectorAll(":scope > span:not(.export-checkbox-svg)").forEach((s) => {
        if (!s.textContent?.trim() && !s.querySelector("*")) s.remove();
      });
    }
    count++;
  });
  return count;
}
