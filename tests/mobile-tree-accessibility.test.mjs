import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * 轻量 HTML 标签栈检查器：严格检测是否存在 button 嵌套 button 或 role="button" 嵌套在 button 内部。
 */
function findNestedInteractiveViolations(html) {
  const violations = [];
  const stack = [];
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "path", "circle", "rect", "line", "polyline", "polygon"]);
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?\/?>/g;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const full = match[0];
    const tag = match[1].toLowerCase();
    const attrs = match[2] || "";
    const isClose = full.startsWith("</");
    const isSelfClose = full.endsWith("/>") || voidTags.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.splice(i);
          break;
        }
      }
      continue;
    }

    const roleMatch = attrs.match(/\brole\s*=\s*["']([^"']+)["']/i);
    const role = roleMatch ? roleMatch[1].toLowerCase() : "";
    const isInteractive = tag === "button" || tag === "a" || role === "button";
    const insideButton = stack.some((s) => s.tag === "button" || s.role === "button");

    if (isInteractive && insideButton) {
      violations.push({
        parent: stack.find((s) => s.tag === "button" || s.role === "button"),
        child: { tag, role, snippet: full.slice(0, 140) },
      });
    }

    if (!isSelfClose) {
      stack.push({ tag, role });
    }
  }
  return violations;
}

test("P2-4: Mobile Sidebar renders sibling <button> controls with zero nested buttons, accessible labels, touch targets, and focus restoration", async () => {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const tmp = await mkdtemp(path.join(cacheRoot, "tydora-sidebar-a11y-"));
  const bundleFile = path.join(tmp, "sidebar-bundle.mjs");

  // 提供 SSR 环境所需的最小全局对象
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };

  try {
    await build({
      entryPoints: [path.join(REPO_ROOT, "web", "features", "sidebar", "Sidebar.tsx")],
      outfile: bundleFile,
      bundle: true,
      format: "esm",
      platform: "node",
      jsx: "automatic",
      packages: "external",
      define: {
        __TYDORA_BUILD_ID__: JSON.stringify("dev"),
      },
      alias: {
        "@shared": path.join(REPO_ROOT, "shared"),
        "@": path.join(REPO_ROOT, "src"),
      },
      logLevel: "silent",
    });

    const { default: Sidebar } = await import(pathToFileURL(bundleFile).href);
    const noop = () => {};
    const noopAsync = async () => true;

    const html = renderToStaticMarkup(
      React.createElement(Sidebar, {
        notes: [
          {
            slug: "welcome",
            title: "欢迎文档",
            updated: 1_800_000_000_000,
            published: true,
            canEdit: true,
          },
          {
            slug: "notes/mobile-guide",
            title: "移动端指南",
            updated: 1_800_000_001_000,
            published: false,
            canEdit: true,
          },
        ],
        folders: ["notes"],
        activeSlug: "welcome",
        open: true,
        isMobile: true,
        width: 280,
        pulling: null,
        pullWidth: 280,
        onStartPull: noop,
        onCloseMobile: noop,
        onSelectNote: noop,
        onCreateNote: noop,
        onCreateFolder: noopAsync,
        onRenameNote: noopAsync,
        onRenameFolder: noopAsync,
        onDuplicateNote: async () => {},
        onDeleteSelection: noop,
        onPublishNote: async () => {},
        onUnpublishNote: async () => {},
        onTogglePinNote: noopAsync,
        onEnableProtection: async () => ({ ok: true }),
        onOpenSettings: noop,
        onToast: noop,
      }),
    );

    // 1. 严格零嵌套交互控件（不允许 button 内嵌 button 或 role="button"）
    const violations = findNestedInteractiveViolations(html);
    assert.deepEqual(
      violations,
      [],
      `found nested interactive controls in mobile Sidebar DOM: ${JSON.stringify(violations)}`,
    );
    assert.doesNotMatch(
      html,
      /<span[^>]*role="button"/i,
      "must not use <span role=\"button\"> for mobile note actions",
    );

    // 2. 验证文章行使用容器 + 两个兄弟 <button type="button">（打开文章 & 更多操作）
    assert.match(html, /<div[^>]*data-tree-path="welcome"[^>]*data-is-dir="0"/);
    assert.match(html, /<button[^>]*type="button"[^>]*aria-label="打开文章：welcome"/);
    assert.match(
      html,
      /<button[^>]*type="button"[^>]*data-mobile-note-more="welcome"[^>]*aria-label="更多操作：welcome"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/,
    );
    assert.match(
      html,
      /data-mobile-note-more="welcome"[^>]*min-w-\[36px\]\s+min-h-\[36px\]/,
      "mobile more-actions button must have generous touch target (>= 36x36)",
    );
    assert.match(
      html,
      /data-mobile-note-more="welcome"[^>]*focus-visible:ring-2/,
      "mobile more-actions button must expose visible keyboard focus style",
    );

    // 3. 验证键盘交互与菜单关闭后焦点归还实现（源码契约核验）
    const sidebarSrc = await readFile(
      path.join(REPO_ROOT, "web", "features", "sidebar", "Sidebar.tsx"),
      "utf8",
    );
    const menuSrc = await readFile(
      path.join(REPO_ROOT, "web", "features", "sidebar", "TreeContextMenu.tsx"),
      "utf8",
    );
    assert.match(sidebarSrc, /ctxTriggerRef\.current\s*=\s*triggerEl/, "must remember trigger button for focus restoration");
    assert.match(sidebarSrc, /trigger\.focus\(\{\s*preventScroll:\s*true\s*\}\)/, "must restore focus to trigger button on menu close");
    assert.match(menuSrc, /e\.key === "Enter" \|\| e\.key === " "/, "context menu must support Enter/Space activation");
    assert.match(menuSrc, /e\.key === "ArrowDown"/, "context menu must support keyboard arrow navigation");
    assert.match(menuSrc, /e\.key === "Escape"/, "context menu must close cleanly on Escape");
  } finally {
    delete globalThis.localStorage;
    await rm(tmp, { recursive: true, force: true });
  }
});
