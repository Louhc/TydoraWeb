import { Node } from "@tiptap/core";
import { NodeSelection, Plugin, Selection } from "@tiptap/pm/state";
import { installMarkdownRuleOnce } from "./markdown-setup";

export interface FrontmatterOptions {
  onSwitchToSource?: () => void;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    frontmatter: {
      updateFrontmatterSilently: (raw: string) => ReturnType;
    };
  }
}

function isInFirstBodyBlockAfterFrontmatter(
  $pos: { depth: number; index: (depth?: number) => number },
): boolean {
  if ($pos.depth < 1 || $pos.index(0) !== 1) return false;
  for (let depth = 1; depth < $pos.depth; depth++) {
    if ($pos.index(depth) !== 0) return false;
  }
  return true;
}

function blockBackwardIntoFrontmatter(
  editor: { state: any; view?: any },
  frontmatterName: string,
  dir: "up" | "left",
): boolean {
  const { selection, doc } = editor.state;
  const first = doc.firstChild;
  if (first?.type.name !== frontmatterName) return false;
  if (selection instanceof NodeSelection) {
    return selection.from === first.nodeSize;
  }
  if (!selection.empty) return false;
  const { $from } = selection;
  if (!$from.parent.isTextblock) {
    return selection.from <= first.nodeSize;
  }
  if (!isInFirstBodyBlockAfterFrontmatter($from)) return false;
  if (dir === "left") return $from.parentOffset === 0;
  return typeof editor.view?.endOfTextblock === "function"
    ? editor.view.endOfTextblock("up")
    : true;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export const Frontmatter = Node.create<FrontmatterOptions>({
  name: "frontmatter",
  atom: true,
  selectable: false,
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

  addCommands() {
    return {
      updateFrontmatterSilently: (raw: string) => ({ state, dispatch }) => {
        const firstChild = state.doc.firstChild;
        if (firstChild?.type.name !== this.name || firstChild.attrs.raw === raw) return false;
        if (dispatch) {
          const tr = state.tr
            .setNodeMarkup(0, undefined, { ...firstChild.attrs, raw })
            .setMeta("addToHistory", false)
            .setMeta("frontmatterSilent", true)
            .setMeta("preventUpdate", true);
          dispatch(tr);
        }
        return true;
      },
    };
  },

  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const { selection, doc } = editor.state;
        if (!selection.empty || doc.firstChild?.type.name !== this.name) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0 || !isInFirstBodyBlockAfterFrontmatter($from)) return false;
        // 仅拦截顶层普通段落向 frontmatter 的越界删除；标题/列表/引用/代码块等先允许自身降级或退层
        if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") return false;
        if ($from.parent.content.size === 0 && doc.childCount > 2) {
          const from = $from.before(1);
          const to = $from.after(1);
          const tr = editor.state.tr.delete(from, to);
          tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size)), 1));
          editor.view.dispatch(tr.scrollIntoView());
          return true;
        }
        return true;
      },
      ArrowUp: ({ editor }) => {
        return blockBackwardIntoFrontmatter(editor, this.name, "up");
      },
      ArrowLeft: ({ editor }) => {
        return blockBackwardIntoFrontmatter(editor, this.name, "left");
      },
      "Mod-a": ({ editor }) => {
        const { doc } = editor.state;
        if (doc.firstChild?.type.name !== this.name) return false;
        return editor.commands.setTextSelection({
          from: doc.firstChild.nodeSize,
          to: doc.content.size,
        });
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        filterTransaction: (tr, state) => {
          if (state.doc.firstChild?.type.name !== this.name) return true;
          if (tr.doc.firstChild?.type.name === this.name) return true;
          return Boolean(tr.getMeta("frontmatterExternalSetContent"));
        },
      }),
    ];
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
