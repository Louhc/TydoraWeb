import { Node, mergeAttributes } from "@tiptap/core";
import {
  decodePaperRef,
  encodePaperRef,
  normalizePaperRef,
  serializePaperRef,
  type PaperRefAnchor,
} from "@shared/paper-format";
import {
  installMarkdownRuleOnce,
  installWordMarkCleanup,
  WORD_MARK_END,
  WORD_MARK_START,
} from "./markdown-setup";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function anchorFromAttrs(attrs: Record<string, unknown>): PaperRefAnchor | null {
  return normalizePaperRef(attrs);
}

export const PaperRef = Node.create({
  name: "paperRef",
  inline: true,
  group: "inline",
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      anchorId: { default: "" },
      label: { default: "" },
      kind: { default: "text" },
      pageIndex: { default: 0 },
      pdfHash: { default: "" },
      rects: { default: [] },
      quote: { default: null },
      prefix: { default: null },
      suffix: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span[data-paper-ref]",
        getAttrs: (element) => {
          const anchor = decodePaperRef((element as HTMLElement).getAttribute("data-paper-ref") || "");
          return anchor ? { ...anchor } : false;
        },
      },
    ];
  },

  renderHTML({ node }) {
    const anchor = anchorFromAttrs(node.attrs);
    if (!anchor) return ["span", { class: "paper-ref paper-ref-invalid" }, "无效论文引用"];
    return [
      "span",
      mergeAttributes({
        class: "paper-ref",
        "data-paper-ref": encodePaperRef(anchor),
        "data-anchor-id": anchor.anchorId,
        title: anchor.quote || anchor.label,
      }),
      anchor.label,
    ];
  },

  extendNodeSchema(schema) {
    return {
      ...schema,
      leafText: (node: any) => String(node.attrs.label || ""),
    };
  },

  addNodeView() {
    return ({ node }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.contentEditable = "false";
      let current = anchorFromAttrs(node.attrs);

      const sync = (next: PaperRefAnchor | null) => {
        current = next;
        button.className = `paper-ref${next ? "" : " paper-ref-invalid"}`;
        button.textContent = next?.label || "无效论文引用";
        button.title = next?.quote || next?.label || "引用数据无效";
        button.dataset.anchorId = next?.anchorId || "";
        button.disabled = !next;
      };
      sync(current);

      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!current) return;
        window.dispatchEvent(new CustomEvent("paper-ref-click", { detail: { anchor: current } }));
      });

      return {
        dom: button,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          sync(anchorFromAttrs(updatedNode.attrs));
          return true;
        },
      };
    };
  },
}).extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const anchor = anchorFromAttrs(node.attrs);
          if (anchor) state.write(serializePaperRef(anchor));
        },
        parse: {
          setup(markdownit: any) {
            installWordMarkCleanup(markdownit);
            if (!installMarkdownRuleOnce(markdownit, "paper_ref")) return;
            markdownit.inline.ruler.before("link", "paper_ref", (state: any, silent: boolean) => {
              const start = state.pos;
              if (state.src.charCodeAt(start) !== 0x5b) return false;
              const labelEnd = state.md.helpers.parseLinkLabel(state, start, false);
              if (labelEnd < 0 || state.src[labelEnd + 1] !== "(") return false;
              const schemeStart = labelEnd + 2;
              if (!state.src.startsWith("paperref:", schemeStart)) return false;
              const payloadStart = schemeStart + "paperref:".length;
              const close = state.src.indexOf(")", payloadStart);
              if (close < 0) return false;
              const payload = state.src.slice(payloadStart, close);
              const anchor = decodePaperRef(payload);
              if (!anchor) return false;
              if (!silent) {
                const token = state.push("html_inline", "", 0);
                token.content = `${WORD_MARK_START}<span class="paper-ref" data-paper-ref="${escapeHtml(encodePaperRef(anchor))}">${escapeHtml(anchor.label)}</span>${WORD_MARK_END}`;
              }
              state.pos = close + 1;
              return true;
            });
          },
        },
      },
    };
  },
});
