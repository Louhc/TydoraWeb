import { Extension, InputRule } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

export interface NestedListAfterHardBreakParams {
  state: any;
  tr: any;
  range: { from: number; to: number };
  listTypeName: "bulletList" | "orderedList";
  listAttrs?: Record<string, unknown>;
}

/**
 * 在列表项（listItem / taskItem）内部的段落中，若用户在 Shift+Enter（hardBreak）之后
 * 输入 `- ` / `* ` / `+ ` 或 `1. `，将当前段落于该 hardBreak 处拆分，
 * 把后半部分转为嵌套子列表，并把光标置于新子列表项的开头。
 * 不满足条件时返回 false（不改动 tr，交给普通输入）。
 */
export function applyNestedListAfterHardBreak({
  state,
  tr,
  range,
  listTypeName,
  listAttrs,
}: NestedListAfterHardBreakParams): boolean {
  const doc = state.doc;
  const schema = state.schema;
  const listType = schema.nodes[listTypeName];
  const listItemType = schema.nodes.listItem;
  const paragraphType = schema.nodes.paragraph;
  if (!listType || !listItemType || !paragraphType) return false;

  const $from = doc.resolve(range.from);
  if ($from.parent.type.name !== "paragraph") return false;
  if ($from.marks().some((m: any) => m.type.spec.code || m.type.name === "code")) return false;

  // 必须位于列表项（listItem / taskItem）内部
  let inListItem = false;
  for (let d = $from.depth - 1; d >= 1; d--) {
    const name = $from.node(d).type.name;
    if (name === "listItem" || name === "taskItem") {
      inListItem = true;
      break;
    }
  }
  if (!inListItem) return false;

  const pPos = $from.before();
  const contentStart = pPos + 1;
  const parent = $from.parent;
  const markerStartOff = range.from - contentStart;
  const markerEndOff = range.to - contentStart;
  if (markerStartOff < 0 || markerEndOff < markerStartOff || markerEndOff > parent.content.size) {
    return false;
  }

  // 允许 hardBreak 与 `- ` 之间存在空格/制表符缩进，往前定位紧邻的 hardBreak
  let trimOff = markerStartOff;
  while (trimOff > 0) {
    const $probe = doc.resolve(contentStart + trimOff);
    const nb = $probe.nodeBefore;
    if (nb && nb.isText) {
      const txt = nb.text || "";
      let k = txt.length;
      while (k > 0 && (txt[k - 1] === " " || txt[k - 1] === "\t")) k--;
      trimOff -= txt.length - k;
      if (k > 0) return false; // 遇到非空白文字，说明不是行首
      continue;
    }
    break;
  }

  if (trimOff <= 0) return false;
  const $beforeTrim = doc.resolve(contentStart + trimOff);
  const hbNode = $beforeTrim.nodeBefore;
  if (!hbNode || hbNode.type.name !== "hardBreak") return false;

  const hbStartOff = trimOff - hbNode.nodeSize;
  const before = parent.content.cut(0, hbStartOff);
  const after = parent.content.cut(markerEndOff, parent.content.size);

  const subItem = listItemType.create(null, paragraphType.create(null, after));
  const subList = listType.create(listAttrs ?? null, subItem);

  let caretPos: number;
  if (before.size > 0) {
    const prevPara = paragraphType.create(parent.attrs, before);
    tr.replaceWith(pPos, pPos + parent.nodeSize, Fragment.fromArray([prevPara, subList]));
    // prevPara + subList(+1) + listItem(+1) + subPara(+1)
    caretPos = pPos + prevPara.nodeSize + 3;
  } else if ($from.index($from.depth - 1) > 0) {
    tr.replaceWith(pPos, pPos + parent.nodeSize, subList);
    caretPos = pPos + 3;
  } else {
    const emptyPara = paragraphType.create(parent.attrs);
    tr.replaceWith(pPos, pPos + parent.nodeSize, Fragment.fromArray([emptyPara, subList]));
    caretPos = pPos + emptyPara.nodeSize + 3;
  }

  tr.setSelection(TextSelection.create(tr.doc, caretPos));
  return true;
}

export const NestedListInput = Extension.create({
  name: "nestedListInput",
  addInputRules() {
    return [
      new InputRule({
        find: /([-+*])\s$/,
        handler: ({ state, range }) => {
          const ok = applyNestedListAfterHardBreak({
            state,
            tr: state.tr,
            range,
            listTypeName: "bulletList",
          });
          if (!ok) return null;
        },
      }),
      new InputRule({
        find: /(\d+)\.\s$/,
        handler: ({ state, range, match }) => {
          const start = Number(match[1]) || 1;
          const ok = applyNestedListAfterHardBreak({
            state,
            tr: state.tr,
            range,
            listTypeName: "orderedList",
            listAttrs: { start },
          });
          if (!ok) return null;
        },
      }),
    ];
  },
});
