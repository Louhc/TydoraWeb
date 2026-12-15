import { nodeInputRule } from "@tiptap/core";
import HorizontalRule, { type HorizontalRuleOptions } from "@tiptap/extension-horizontal-rule";
import { Node } from "@tiptap/core";
import { extractRawFrontmatterBlock, parseFrontmatter } from "@shared/frontmatter-format";
import { getSlidePages, isSlidesDocument } from "./slide-editor-model";
import { installMarkdownRuleOnce } from "./markdown-setup";

function isSlidesMarkdown(source: string): boolean {
  const extracted = extractRawFrontmatterBlock(source);
  return Boolean(extracted && parseFrontmatter(extracted.raw).kind === "slides");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export interface SlideAwareHorizontalRuleOptions extends HorizontalRuleOptions {
  onOpenSlideInspector?: (pageIndex: number) => void;
}

export const SlideAwareHorizontalRule = HorizontalRule.extend<SlideAwareHorizontalRuleOptions>({
  priority: 200,

  addOptions() {
    const parent = this.parent?.();
    return {
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      nextNodeType: parent?.nextNodeType ?? "paragraph",
      onOpenSlideInspector: undefined,
    };
  },
  addAttributes() {
    return {
      marker: {
        default: "---",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-markdown-marker") || "---",
        renderHTML: (attributes: Record<string, string>) => attributes.marker && attributes.marker !== "---"
          ? { "data-markdown-marker": attributes.marker }
          : {},
      },
    };
  },

  addInputRules() {
    return [
      nodeInputRule({ find: /^(?:---|—-)$/, type: this.type, getAttributes: { marker: "---" } }),
      nodeInputRule({ find: /^___\s$/, type: this.type, getAttributes: { marker: "___" } }),
      nodeInputRule({ find: /^\*\*\*\s$/, type: this.type, getAttributes: { marker: "***" } }),
    ];
  },

  addNodeView() {
    const onOpenSlideInspector = this.options.onOpenSlideInspector;
    return ({ node: initialNode, editor, getPos, HTMLAttributes }) => {
      let currentNode = initialNode;
      let position: number | undefined;
      try {
        position = getPos();
      } catch {
        position = undefined;
      }
      const slideBoundary = currentNode.attrs.marker === "---" &&
        typeof position === "number" && position >= 0 &&
        editor.state.doc.resolve(position).depth === 0 &&
        isSlidesDocument(editor.state.doc);

      if (!slideBoundary) {
        const dom = document.createElement("hr");
        for (const [name, value] of Object.entries(HTMLAttributes)) {
          if (value !== null && value !== undefined) dom.setAttribute(name, String(value));
        }
        return {
          dom,
          update(updatedNode) {
            if (updatedNode.type !== currentNode.type) return false;
            currentNode = updatedNode;
            return true;
          },
          ignoreMutation: () => true,
        };
      }

      const dom = document.createElement("div");
      const rule = document.createElement("hr");
      const label = document.createElement("span");
      const settings = document.createElement("button");
      dom.className = "slide-separator-node";
      rule.className = "slide-separator";
      label.className = "slide-separator-label";
      label.setAttribute("aria-hidden", "true");
      settings.type = "button";
      settings.className = "slide-separator-settings";
      settings.contentEditable = "false";
      settings.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/></svg>';
      settings.innerHTML += '<span>页面设置</span>';
      for (const [name, value] of Object.entries(HTMLAttributes)) {
        if (value !== null && value !== undefined) rule.setAttribute(name, String(value));
      }
      dom.append(rule, label, settings);

      let targetPageIndex = 0;
      const sync = () => {
        try {
          position = getPos();
          const page = getSlidePages(editor.state.doc).find((candidate) => candidate.boundaryPos === position);
          if (page && currentNode.attrs.marker === "---") {
            targetPageIndex = page.index;
            const pageNumber = page.index + 1;
            dom.classList.remove("slide-config-opening");
            rule.dataset.slideSeparator = "1";
            rule.dataset.slideFrom = String(page.index);
            rule.dataset.slideTo = String(pageNumber);
            rule.dataset.slideLabel = `第 ${pageNumber} 页`;
            rule.setAttribute("aria-label", `第 ${pageNumber} 页开始`);
            label.textContent = rule.dataset.slideLabel;
            label.hidden = false;
            settings.hidden = false;
            settings.dataset.openSlideInspector = String(pageNumber);
            settings.setAttribute("aria-label", `打开第 ${pageNumber} 页检查器`);
            settings.title = `第 ${pageNumber} 页设置`;
            return;
          }
        } catch {
        }
        dom.classList.add("slide-config-opening");
        rule.removeAttribute("data-slide-separator");
        rule.removeAttribute("data-slide-from");
        rule.removeAttribute("data-slide-to");
        rule.removeAttribute("data-slide-label");
        rule.removeAttribute("aria-label");
        label.hidden = true;
        settings.hidden = true;
      };

      settings.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenSlideInspector?.(targetPageIndex);
      });
      sync();
      editor.on("transaction", sync);
      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type !== currentNode.type) return false;
          currentNode = updatedNode;
          sync();
          return true;
        },
        stopEvent: (event) => event.target instanceof Element && Boolean(event.target.closest(".slide-separator-settings")),
        ignoreMutation: () => true,
        destroy() {
          editor.off("transaction", sync);
        },
      };
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Enter": ({ editor }) => {
        if (!isSlidesDocument(editor.state.doc) || editor.state.selection.$from.parent.type.spec.code) return false;
        return editor.commands.setHorizontalRule();
      },
    };
  },

  addStorage() {
    const parent = this.parent?.();
    return {
      markdown: {
        ...parent?.markdown,
        serialize(state: any, node: any, doc: any, index: number) {
          const marker = isSlidesDocument(doc) && ["***", "___"].includes(node.attrs.marker)
            ? node.attrs.marker
            : "---";
          state.write(marker);
          if (doc.child(index + 1)?.type.name === "slideFrontmatter") state.write("\n");
          else state.closeBlock(node);
        },
        parse: {
          setup(markdownit: any) {
            parent?.markdown?.parse?.setup?.(markdownit);
            if (!installMarkdownRuleOnce(markdownit, "slide_hr_marker")) return;
            const defaultRenderer = markdownit.renderer.rules.hr;
            markdownit.renderer.rules.hr = (tokens: any[], index: number, options: any, env: any, self: any) => {
              const token = tokens[index];
              token.attrSet("data-markdown-marker", ["***", "___"].includes(token.markup) ? token.markup : "---");
              return defaultRenderer
                ? defaultRenderer(tokens, index, options, env, self)
                : self.renderToken(tokens, index, options);
            };
          },
        },
      },
    };
  },
});

export interface SlideFrontmatterOptions {
  onSwitchToSource?: () => void;
  onOpenSlideInspector?: (pageIndex: number) => void;
}

export const SlideFrontmatter = Node.create<SlideFrontmatterOptions>({
  name: "slideFrontmatter",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  isolating: true,

  addOptions() {
    return { onSwitchToSource: undefined, onOpenSlideInspector: undefined };
  },

  addAttributes() {
    return { raw: { default: "" } };
  },

  parseHTML() {
    return [{
      tag: "pre[data-slide-frontmatter]",
      getAttrs: (element) => ({ raw: (element as HTMLElement).textContent || "" }),
    }];
  },

  renderHTML({ node }) {
    return ["pre", { "data-slide-frontmatter": "1", contenteditable: "false" }, String(node.attrs.raw || "")];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.write(String(node.attrs.raw || ""));
          state.closeBlock(node);
        },
        parse: {
          setup(markdownit: any) {
            if (!installMarkdownRuleOnce(markdownit, "slide_frontmatter")) return;
            markdownit.block.ruler.before("hr", "slide_frontmatter", (state: any, startLine: number, endLine: number, silent: boolean) => {
              if (startLine === 0 || !isSlidesMarkdown(state.src)) return false;
              const isSeparator = (line: number) => {
                const start = state.bMarks[line] + state.tShift[line];
                return /^ {0,3}---[ \t]*$/.test(state.src.slice(start, state.eMarks[line]));
              };
              if (!isSeparator(startLine) || startLine + 2 >= endLine) return false;
              const firstFieldStart = state.bMarks[startLine + 1] + state.tShift[startLine + 1];
              const firstField = state.src.slice(firstFieldStart, state.eMarks[startLine + 1]);
              if (!/^ {0,3}(?:layout|background|class)\s*:/.test(firstField)) return false;
              let closeLine = startLine + 2;
              while (closeLine < endLine && !isSeparator(closeLine)) closeLine++;
              if (closeLine >= endLine) return false;
              if (silent) return true;

              const separatorToken = state.push("hr", "hr", 0);
              separatorToken.markup = "---";
              separatorToken.map = [startLine, startLine + 1];
              const rawStart = state.bMarks[startLine + 1] + state.tShift[startLine + 1];
              const raw = state.src.slice(rawStart, state.eMarks[closeLine]);
              const token = state.push("html_block", "", 0);
              token.content = `<pre data-slide-frontmatter="1">${escapeHtml(raw)}</pre>\n`;
              token.map = [startLine + 1, closeLine + 1];
              state.line = closeLine + 1;
              return true;
            });
          },
        },
      },
    };
  },
});
