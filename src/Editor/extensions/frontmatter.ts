import { Node } from "@tiptap/core";
import { installMarkdownRuleOnce } from "./markdown-setup";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export const Frontmatter = Node.create({
  name: "frontmatter",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return { raw: { default: "" } };
  },

  parseHTML() {
    return [{
      tag: "pre[data-frontmatter]",
      getAttrs: (element) => ({ raw: (element as HTMLElement).textContent || "" }),
    }];
  },

  renderHTML({ node }) {
    return ["pre", { "data-type": "frontmatter", "data-frontmatter": "1" }, String(node.attrs.raw || "")];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("pre");
      dom.dataset.type = "frontmatter";
      dom.dataset.frontmatter = "1";
      dom.contentEditable = "false";
      const code = document.createElement("code");
      code.className = "frontmatter-content";
      code.textContent = String(node.attrs.raw || "");
      dom.appendChild(code);
      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          code.textContent = String(updatedNode.attrs.raw || "");
          return true;
        },
        ignoreMutation: () => true,
      };
    };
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
            if (!installMarkdownRuleOnce(markdownit, "frontmatter")) return;
            markdownit.block.ruler.before("hr", "frontmatter", (state: any, startLine: number, endLine: number, silent: boolean) => {
              if (startLine !== 0 || state.sCount[startLine] !== 0) return false;
              const firstStart = state.bMarks[startLine] + state.tShift[startLine];
              const firstEnd = state.eMarks[startLine];
              if (state.src.slice(firstStart, firstEnd).trim() !== "---") return false;
              let closeLine = startLine + 1;
              for (; closeLine < endLine; closeLine++) {
                const start = state.bMarks[closeLine] + state.tShift[closeLine];
                const end = state.eMarks[closeLine];
                const line = state.src.slice(start, end).trim();
                if (line === "---" || line === "...") break;
              }
              if (closeLine >= endLine) return false;
              if (silent) return true;
              const raw = state.src.slice(0, state.eMarks[closeLine]);
              const token = state.push("html_block", "", 0);
              token.content = `<pre data-frontmatter="1">${escapeHtml(raw)}</pre>\n`;
              token.map = [startLine, closeLine + 1];
              state.line = closeLine + 1;
              return true;
            });
          },
        },
      },
    };
  },
});
