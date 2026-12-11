import { nodeInputRule } from "@tiptap/core";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import { Node } from "@tiptap/core";
import { extractRawFrontmatterBlock, parseFrontmatter } from "@shared/frontmatter-format";
import { installMarkdownRuleOnce } from "./markdown-setup";

function isSlidesDocument(doc: any): boolean {
  const frontmatter = doc?.firstChild;
  return frontmatter?.type.name === "frontmatter" &&
    parseFrontmatter(String(frontmatter.attrs.raw || "")).kind === "slides";
}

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

export const SlideAwareHorizontalRule = HorizontalRule.extend({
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
    return ({ node: initialNode, editor, getPos, HTMLAttributes }) => {
      const dom = document.createElement("hr");
      let currentNode = initialNode;
      for (const [name, value] of Object.entries(HTMLAttributes)) {
        if (value !== null && value !== undefined) dom.setAttribute(name, String(value));
      }

      const sync = () => {
        let slideIndex = -1;
        try {
          const position = getPos();
          if (
            typeof position === "number" &&
            currentNode.attrs.marker === "---" &&
            editor.state.doc.resolve(position).depth === 0 &&
            isSlidesDocument(editor.state.doc)
          ) {
            let separatorIndex = 0;
            editor.state.doc.forEach((child, offset) => {
              if (child.type.name !== currentNode.type.name || child.attrs.marker !== "---") return;
              if (offset === position) slideIndex = separatorIndex;
              separatorIndex++;
            });
          }
        } catch {
          slideIndex = -1;
        }

        if (slideIndex >= 0) {
          const nextPage = slideIndex + 2;
          dom.classList.add("slide-separator");
          dom.dataset.slideSeparator = "1";
          dom.dataset.slideFrom = String(slideIndex + 1);
          dom.dataset.slideTo = String(nextPage);
          dom.dataset.slideLabel = `第 ${slideIndex + 1} 页结束 · 下一页 ${nextPage}`;
          dom.setAttribute("aria-label", `第 ${slideIndex + 1} 页结束，下一页第 ${nextPage} 页`);
        } else {
          dom.classList.remove("slide-separator");
          dom.removeAttribute("data-slide-separator");
          dom.removeAttribute("data-slide-from");
          dom.removeAttribute("data-slide-to");
          dom.removeAttribute("data-slide-label");
          dom.removeAttribute("aria-label");
        }
      };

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
        ignoreMutation: () => true,
        destroy() {
          editor.off("transaction", sync);
        },
      };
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
}

export const SlideFrontmatter = Node.create<SlideFrontmatterOptions>({
  name: "slideFrontmatter",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  isolating: true,

  addOptions() {
    return { onSwitchToSource: undefined };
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
