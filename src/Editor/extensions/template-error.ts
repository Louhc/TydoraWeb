import { Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * 模板语法错误块节点（`<span data-template-error data-reason="...">源码</span>`）。
 *
 * 与 `src/Editor/theme.css` 的 `[data-template-error]` 样式配合：
 * - 默认收起源码并展示 `data-reason` 报错提示；
 * - 光标贴住或落入错误块内部时，附加 `.is-expanded` 装饰展开原始字面量供就地修正；
 * - Markdown 序列化逐字节写回 `node.textContent`，绝不篡改用户源码。
 */
export const TemplateError = Node.create({
  name: "templateError",
  inline: true,
  group: "inline",
  content: "text*",
  marks: "",

  addAttributes() {
    return {
      reason: {
        default: "⚠ 错误：模板写法无法解析",
        parseHTML: (el) => el.getAttribute("data-reason") || "⚠ 错误：模板写法无法解析",
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-template-error]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      {
        "data-template-error": "",
        "data-reason": HTMLAttributes.reason || "⚠ 错误：模板写法无法解析",
      },
      0,
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("tydoraTemplateErrorExpand"),
        props: {
          decorations: (state) => {
            const { from, to } = state.selection;
            const decos: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== this.name) return true;
              const end = pos + node.nodeSize;
              if (to >= pos && from <= end) {
                decos.push(Decoration.node(pos, end, { class: "is-expanded" }));
              }
              return false;
            });
            return decos.length ? DecorationSet.create(state.doc, decos) : DecorationSet.empty;
          },
        },
      }),
    ];
  },
}).extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.write(node.textContent ?? "");
        },
      },
    };
  },
});
