import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import {
  AtomicRangeSelection,
  atomicSelectionPluginKey,
  createNormalizedSelection,
  findEnclosingRubyDepth,
  getAdjacentBlockUnit,
  getBlockUnitAt,
  getBodyStartOffset,
  INLINE_ATOMIC_TYPES,
  isProtectedBlockAtom,
  isSelectableBlockAtom,
  SET_SELECTION_ORIGIN_META,
  type AtomicSelectionPluginState,
  type SelectionOriginMeta,
} from "./model";

export interface KeyboardSelectionOutcome {
  handled: boolean;
  selection: Selection | null;
  origin?: SelectionOriginMeta | null;
  focusedCompositeRange?: [number, number] | null;
}

/**
 * 删除指定范围并按规范第 6.1 节安全安置光标：
 * - 删整块时不合并两侧段落，优先紧邻下段开头，其次上段末尾；
 * - 绝不自动设为 NodeSelection 选中紧邻的受保护块级原子；
 * - 两侧均无法放置光标时在原处补空段落（与删除同一撤销步）。
 */
export function deleteBlockAtomRangeAndPlaceCaret(
  editor: Editor,
  deleteFrom: number,
  deleteTo: number,
): boolean {
  const { state, view } = editor;
  const { doc, schema } = state;
  const bodyStart = getBodyStartOffset(doc);
  const clampedFrom = Math.max(bodyStart, Math.min(deleteFrom, doc.content.size));
  const clampedTo = Math.max(clampedFrom, Math.min(deleteTo, doc.content.size));
  if (clampedFrom === clampedTo) return false;

  const deletesAllBody = clampedFrom === bodyStart && clampedTo === doc.content.size;
  const tr = state.tr;

  if (deletesAllBody && schema.nodes.paragraph) {
    tr.replaceWith(clampedFrom, clampedTo, schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, clampedFrom + 1));
    tr.setMeta(SET_SELECTION_ORIGIN_META, { origin: null, focusedCompositeRange: null });
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  tr.delete(clampedFrom, clampedTo);
  const newBodyStart = getBodyStartOffset(tr.doc);
  const clamped = Math.max(newBodyStart, Math.min(clampedFrom, tr.doc.content.size));
  const $pos = tr.doc.resolve(clamped);
  const after = $pos.nodeAfter;
  const before = $pos.nodeBefore;

  if ($pos.parent.isTextblock) {
    tr.setSelection(TextSelection.create(tr.doc, clamped));
  } else if (after && after.isTextblock) {
    tr.setSelection(TextSelection.create(tr.doc, clamped + 1));
  } else if (before && before.isTextblock && clamped - before.nodeSize >= newBodyStart) {
    tr.setSelection(TextSelection.create(tr.doc, clamped - 1));
  } else if (after && !isProtectedBlockAtom(after)) {
    tr.setSelection(Selection.near($pos, 1));
  } else if (
    before &&
    clamped - before.nodeSize >= newBodyStart &&
    before.type.name !== "frontmatter" &&
    !isProtectedBlockAtom(before)
  ) {
    tr.setSelection(Selection.near($pos, -1));
  } else if (schema.nodes.paragraph) {
    tr.insert(clamped, schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, clamped + 1));
  } else {
    tr.setSelection(Selection.near($pos, 1));
  }

  tr.setMeta(SET_SELECTION_ORIGIN_META, { origin: null, focusedCompositeRange: null });
  view.dispatch(tr.scrollIntoView());
  return true;
}

function dispatchFocusUnit(
  editor: Editor,
  from: number,
  to: number,
  composite: boolean,
): boolean {
  const { state, view } = editor;
  const sel = composite
    ? createNormalizedSelection(state.doc, from, to)
    : NodeSelection.create(state.doc, from);
  const origin: SelectionOriginMeta = {
    kind: "object",
    range: [from, to],
    fromObjectFocus: true,
    direction: 1,
  };
  const tr = state.tr
    .setSelection(sel)
    .setMeta("addToHistory", false)
    .setMeta(SET_SELECTION_ORIGIN_META, {
      origin,
      focusedCompositeRange: composite ? [from, to] : null,
    });
  view.dispatch(tr.scrollIntoView());
  return true;
}

function handleBlockStartBackspace(
  editor: Editor,
  $from: ReturnType<ProseMirrorNode["resolve"]>,
  textblockDepth: number,
  bodyStart: number,
): boolean {
  const { state, view } = editor;
  const { doc } = state;
  const textblock = $from.node(textblockDepth);
  const blockPos = $from.before(textblockDepth);

  let tableCellDepth = -1;
  for (let d = textblockDepth - 1; d >= 1; d--) {
    const name = $from.node(d).type.name;
    if (name === "tableCell" || name === "tableHeader") {
      tableCellDepth = d;
      break;
    }
  }

  // 第 1 层：当前块自身先「去格式 / 退一层」（含正文首块与表格单元格内）
  if (textblock.type.name === "heading") {
    return editor.commands.setParagraph();
  }

  if (textblock.type.name === "codeBlock") {
    if (textblock.content.size === 0) {
      return editor.commands.setParagraph();
    }
    return true;
  }

  if (textblockDepth >= 2) {
    const parentDepth = textblockDepth - 1;
    const parentNode = $from.node(parentDepth);
    if (
      (parentNode.type.name === "listItem" || parentNode.type.name === "taskItem") &&
      $from.index(parentDepth) === 0
    ) {
      if (editor.commands.liftListItem(parentNode.type.name)) {
        return true;
      }
    }
    if (parentNode.type.name === "blockquote" && $from.index(parentDepth) === 0) {
      if (editor.commands.lift("blockquote")) {
        return true;
      }
    }
  }

  // 表格单元格最开头：已是普通段落且无前序同格兄弟块，静默阻止防止跨格破坏表格
  if (tableCellDepth !== -1) {
    let atCellStart = true;
    for (let d = tableCellDepth; d < textblockDepth; d++) {
      if ($from.index(d) !== 0) {
        atCellStart = false;
        break;
      }
    }
    if (atCellStart) {
      return true;
    }
  }

  if (textblock.type.name !== "paragraph") {
    return false;
  }

  // 第 3 层：到达受保护前缀边界（紧邻隐藏 frontmatter 或 Slides 首页隐藏配置之后）
  if (textblockDepth === 1 && blockPos <= bodyStart) {
    const blockEnd = $from.after(1);
    if (textblock.content.size === 0 && blockEnd < doc.content.size) {
      const nextNode = doc.resolve(blockEnd).nodeAfter;
      if (nextNode && (nextNode.isTextblock || !isProtectedBlockAtom(nextNode))) {
        const tr = state.tr.delete(blockPos, blockEnd);
        const safePos = Math.min(blockPos, tr.doc.content.size);
        const nextSel = nextNode.isTextblock
          ? TextSelection.create(tr.doc, safePos + 1)
          : Selection.near(tr.doc.resolve(safePos), 1);
        tr.setSelection(nextSel);
        view.dispatch(tr.scrollIntoView());
        return true;
      }
    }
    return true;
  }

  // 第 2 层：前一个块是受保护原子块（沿用两步保护聚焦机制）
  const adjUnit = getAdjacentBlockUnit(doc, blockPos, -1);
  if (adjUnit && isProtectedBlockAtom(adjUnit.node)) {
    if (adjUnit.node.type.name === "horizontalRule" && editor.commands.undoInputRule()) {
      return true;
    }

    const curBlockPos = $from.before(textblockDepth);
    const curBlockEnd = $from.after(textblockDepth);
    const isTrailingEmptyParagraph = textblockDepth === 1 && curBlockEnd === doc.content.size;

    // 特例：块对象下方有多余空段且后面仍有正文 → 删空段并聚焦上方对象
    if (textblock.content.size === 0 && !isTrailingEmptyParagraph) {
      const tr = state.tr.delete(curBlockPos, curBlockEnd);
      const sel = adjUnit.composite
        ? createNormalizedSelection(tr.doc, adjUnit.from, adjUnit.to)
        : NodeSelection.create(tr.doc, adjUnit.from);
      tr.setSelection(sel);
      tr.setMeta(SET_SELECTION_ORIGIN_META, {
        origin: { kind: "object", range: [adjUnit.from, adjUnit.to], fromObjectFocus: true, direction: 1 },
        focusedCompositeRange: adjUnit.composite ? [adjUnit.from, adjUnit.to] : null,
      });
      view.dispatch(tr.scrollIntoView());
      return true;
    }

    return dispatchFocusUnit(editor, adjUnit.from, adjUnit.to, adjUnit.composite);
  }

  // 第 2 层：前一个同级兄弟块是代码块或表格（非空段不吸进前一块；空段删空段并将光标移到前一块末尾）
  const prevSibling = doc.resolve(blockPos).nodeBefore;
  if (prevSibling && (prevSibling.type.name === "codeBlock" || prevSibling.type.name === "table")) {
    if (textblock.content.size > 0) {
      return true;
    }
    const curBlockEnd = $from.after(textblockDepth);
    const tr = state.tr.delete(blockPos, curBlockEnd);
    const targetPos = Math.max(bodyStart, blockPos - 1);
    const clampedTarget = Math.min(targetPos, tr.doc.content.size);
    const nextSel = prevSibling.type.name === "codeBlock"
      ? TextSelection.create(tr.doc, clampedTarget)
      : Selection.near(tr.doc.resolve(clampedTarget), -1);
    tr.setSelection(nextSel);
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  return false;
}

/**
 * 统一处理 Backspace / Delete（规范第 6.1 节）：
 * - 已有范围或对象聚焦：一次删除完整选区（若 repeat 且刚进入保护聚焦，阻止穿透）；
 * - 光标紧邻行内或块级原子：首次聚焦，下一次独立按键再删除；
 * - 保留“块对象下方多余空段按 Backspace 删空段并聚焦上方对象”特例。
 */
export function handleAtomicDelete(
  editor: Editor,
  dir: "backward" | "forward",
  isRepeat = false,
): boolean {
  if (!editor.isEditable) return false;
  const { state, view } = editor;
  const { selection, doc } = state;
  const bodyStart = getBodyStartOffset(doc);
  const pluginState = atomicSelectionPluginKey.getState(state);

  // 1. 已有复合对象聚焦或 AtomicRangeSelection：一次删除完整区间
  if (selection instanceof AtomicRangeSelection) {
    if (isRepeat && pluginState?.focusedCompositeRange) return true;
    return deleteBlockAtomRangeAndPlaceCaret(editor, selection.from, selection.to);
  }

  // 2. 已有 NodeSelection（保护聚焦的第二步：确认删除）
  if (selection instanceof NodeSelection) {
    if (!isProtectedBlockAtom(selection.node)) return false;
    if (isRepeat) return true;
    const unit = getBlockUnitAt(doc, selection.from);
    const deleteFrom = unit ? unit.from : selection.from;
    const deleteTo = unit ? unit.to : selection.to;
    return deleteBlockAtomRangeAndPlaceCaret(editor, deleteFrom, deleteTo);
  }

  if (!selection.empty) return false;
  const { $from } = selection;

  // 3. 光标在块级缝隙（非 textblock 且非 ruby）
  if (!$from.parent.isTextblock && $from.parent.type.name !== "ruby") {
    const unit = getAdjacentBlockUnit(doc, selection.from, dir === "backward" ? -1 : 1);
    if (!unit) return false;
    if (dir === "backward" && unit.node.type.name === "horizontalRule" && editor.commands.undoInputRule()) {
      return true;
    }
    return dispatchFocusUnit(editor, unit.from, unit.to, unit.composite);
  }

  // 4. 光标意外落在 ruby 内部：整块选中 ruby
  if ($from.parent.type.name === "ruby") {
    const rubyStart = $from.before();
    const rubyEnd = $from.after();
    if (
      (dir === "backward" && $from.parentOffset > 0) ||
      (dir === "forward" && $from.parentOffset < $from.parent.content.size)
    ) {
      view.dispatch(
        state.tr
          .setSelection(TextSelection.create(doc, rubyStart, rubyEnd))
          .setMeta("addToHistory", false)
          .scrollIntoView(),
      );
      return true;
    }
  }

  // 5. 行内紧邻 inlineMath / ruby / image / wikiLink：首次聚焦/整块选中
  if ($from.parent.type.name !== "ruby") {
    const adj = dir === "backward" ? $from.nodeBefore : $from.nodeAfter;
    if (adj && INLINE_ATOMIC_TYPES.has(adj.type.name)) {
      const adjFrom = dir === "backward" ? selection.from - adj.nodeSize : selection.from;
      const adjTo = adjFrom + adj.nodeSize;
      if (adj.type.name === "ruby") {
        view.dispatch(
          state.tr
            .setSelection(TextSelection.create(doc, adjFrom, adjTo))
            .setMeta("addToHistory", false)
            .scrollIntoView(),
        );
        return true;
      }
      if (NodeSelection.isSelectable(adj)) {
        view.dispatch(
          state.tr
            .setSelection(NodeSelection.create(doc, adjFrom))
            .setMeta("addToHistory", false)
            .scrollIntoView(),
        );
        return true;
      }
    }
  }

  // 6. 文本块边缘紧邻块级原子（段首 Backspace / 段尾 Delete）
  let textblockDepth = $from.depth;
  if ($from.parent.type.name === "ruby") {
    const atEdge =
      dir === "backward"
        ? $from.parentOffset === 0
        : $from.parentOffset === $from.parent.content.size;
    if (!atEdge || $from.depth < 2) return false;
    const outerDepth = $from.depth - 1;
    const outerNode = $from.node(outerDepth);
    const atOuterEdge =
      dir === "backward"
        ? $from.index(outerDepth) === 0
        : $from.index(outerDepth) === outerNode.childCount - 1;
    if (!atOuterEdge || !outerNode.isTextblock) return false;
    textblockDepth = outerDepth;
  } else {
    const atEdge =
      dir === "backward"
        ? $from.parentOffset === 0
        : $from.parentOffset === $from.parent.content.size;
    if (!atEdge) return false;
  }

  if (textblockDepth < 1) return false;
  if (dir === "backward") {
    return handleBlockStartBackspace(editor, $from, textblockDepth, bodyStart);
  }

  const blockPos = $from.after(textblockDepth);
  const adjUnit = getAdjacentBlockUnit(doc, blockPos, 1);
  if (!adjUnit || !isProtectedBlockAtom(adjUnit.node)) return false;

  return dispatchFocusUnit(editor, adjUnit.from, adjUnit.to, adjUnit.composite);
}

/** 兼容旧导出名 */
export function handleAtomicBackspace(editor: Editor, isRepeat = false): boolean {
  return handleAtomicDelete(editor, "backward", isRepeat);
}

/**
 * 无 Shift 方向键导航（规范第 5.1 节）：
 * - 范围选区退出（只消费一次按键，端点为文本落光标，块外缘紧贴对象则聚焦该对象）；
 * - 块对象聚焦（单节点或复合分页符）对称导航，跳过受保护前缀；
 * - 文本块边缘遇到块级原子时聚焦该对象。
 */
export function resolveBlockAtomArrowNavigation(
  state: { doc: ProseMirrorNode; selection: Selection; pluginState?: AtomicSelectionPluginState | null },
  dir: "up" | "down" | "left" | "right",
  atTextblockEdge = false,
): KeyboardSelectionOutcome {
  const { doc, selection } = state;
  const pluginState = state.pluginState ?? null;
  const bodyStart = getBodyStartOffset(doc);
  const isBackward = dir === "up" || dir === "left";

  const isCompositeFocused = Boolean(
    pluginState?.focusedCompositeRange &&
      selection.from === pluginState.focusedCompositeRange[0] &&
      selection.to === pluginState.focusedCompositeRange[1],
  );

  // 1. 非空范围选区（非对象聚焦）：退出选择到较小端或较大端（规范第 5.1 节）
  if (!selection.empty && !(selection instanceof NodeSelection) && !isCompositeFocused) {
    const exitPos = isBackward ? selection.from : selection.to;
    const $exit = doc.resolve(exitPos);
    if ($exit.parent.isTextblock) {
      return {
        handled: true,
        selection: TextSelection.create(doc, exitPos),
        origin: { kind: "point", range: [exitPos, exitPos] },
        focusedCompositeRange: null,
      };
    }
    // 块外缘退出：若范围内紧贴该边的是块级原子，聚焦这一件
    const insideUnit = getAdjacentBlockUnit(doc, exitPos, isBackward ? 1 : -1);
    if (insideUnit && insideUnit.from >= selection.from && insideUnit.to <= selection.to) {
      return {
        handled: true,
        selection: insideUnit.composite
          ? createNormalizedSelection(doc, insideUnit.from, insideUnit.to)
          : NodeSelection.create(doc, insideUnit.from),
        origin: {
          kind: "object",
          range: [insideUnit.from, insideUnit.to],
          fromObjectFocus: true,
          direction: 1,
        },
        focusedCompositeRange: insideUnit.composite ? [insideUnit.from, insideUnit.to] : null,
      };
    }
    const near = Selection.near($exit, isBackward ? 1 : -1);
    return {
      handled: true,
      selection: near,
      origin: { kind: "point", range: [near.from, near.from] },
      focusedCompositeRange: null,
    };
  }

  // 2. 块对象聚焦（NodeSelection 或复合分页符聚焦）
  if (
    (selection instanceof NodeSelection && isSelectableBlockAtom(selection.node)) ||
    isCompositeFocused
  ) {
    const unit = getBlockUnitAt(doc, selection.from);
    const edgePos = isBackward ? (unit ? unit.from : selection.from) : (unit ? unit.to : selection.to);
    if (isBackward && edgePos <= bodyStart) {
      return { handled: true, selection: null };
    }
    if (!isBackward && edgePos >= doc.content.size) {
      return { handled: true, selection: null };
    }

    const adjUnit = getAdjacentBlockUnit(doc, edgePos, isBackward ? -1 : 1);
    if (adjUnit) {
      return {
        handled: true,
        selection: adjUnit.composite
          ? createNormalizedSelection(doc, adjUnit.from, adjUnit.to)
          : NodeSelection.create(doc, adjUnit.from),
        origin: {
          kind: "object",
          range: [adjUnit.from, adjUnit.to],
          fromObjectFocus: true,
          direction: 1,
        },
        focusedCompositeRange: adjUnit.composite ? [adjUnit.from, adjUnit.to] : null,
      };
    }

    const $edge = doc.resolve(edgePos);
    const sibling = isBackward ? $edge.nodeBefore : $edge.nodeAfter;
    if (!sibling || sibling.type.name === "frontmatter") {
      return { handled: true, selection: null };
    }
    if (sibling.isTextblock) {
      const targetPos = isBackward ? edgePos - 1 : edgePos + 1;
      return {
        handled: true,
        selection: TextSelection.create(doc, targetPos),
        origin: { kind: "point", range: [targetPos, targetPos] },
        focusedCompositeRange: null,
      };
    }
    const near = Selection.near($edge, isBackward ? -1 : 1);
    if (near.from < bodyStart) return { handled: true, selection: null };
    return {
      handled: true,
      selection: near,
      origin: { kind: "point", range: [near.from, near.from] },
      focusedCompositeRange: null,
    };
  }

  // 3. 折叠光标在文本块边缘遇块级原子：先聚焦该对象（规范第 5.1 节）
  if (selection.empty && selection instanceof TextSelection) {
    const $head = selection.$head;
    if ($head.parent.isTextblock && $head.depth >= 1) {
      const isHorizontal = dir === "left" || dir === "right";
      const isAtEdge = isHorizontal
        ? isBackward
          ? $head.parentOffset === 0
          : $head.parentOffset === $head.parent.content.size
        : atTextblockEdge;
      if (isAtEdge) {
        const blockBoundary = isBackward ? $head.before() : $head.after();
        if (isBackward && blockBoundary <= bodyStart) {
          return { handled: true, selection: null };
        }
        const adjUnit = getAdjacentBlockUnit(doc, blockBoundary, isBackward ? -1 : 1);
        if (adjUnit) {
          return {
            handled: true,
            selection: adjUnit.composite
              ? createNormalizedSelection(doc, adjUnit.from, adjUnit.to)
              : NodeSelection.create(doc, adjUnit.from),
            origin: {
              kind: "object",
              range: [adjUnit.from, adjUnit.to],
              fromObjectFocus: true,
              direction: 1,
            },
            focusedCompositeRange: adjUnit.composite ? [adjUnit.from, adjUnit.to] : null,
          };
        }
      }
    }
  }

  return { handled: false, selection: null };
}

/**
 * 带 Shift 方向键扩选与对称退选（规范第 5.2 节）：
 * - 连续块级原子逐个扩选、逐个退选（4 步往返表：A → F1后 → F2后 → F3后 → B → F3后 → F2后 → F1后 → A）；
 * - 从对象聚焦出发：退回原对象恢复聚焦，越过原对象交换锚点外缘自然反向；
 * - 行内原子（inlineMath / ruby / image / wikiLink）：水平一步整块跨越。
 */
export function resolveAtomicShiftArrowSelection(
  state: { doc: ProseMirrorNode; selection: Selection; pluginState?: AtomicSelectionPluginState | null },
  dir: "up" | "down" | "left" | "right",
  atTextblockEdge: boolean,
): KeyboardSelectionOutcome {
  const { doc, selection } = state;
  const pluginState = state.pluginState ?? null;
  const bodyStart = getBodyStartOffset(doc);
  const isBackward = dir === "up" || dir === "left";
  const isHorizontal = dir === "left" || dir === "right";

  const isCompositeFocused = Boolean(
    pluginState?.focusedCompositeRange &&
      selection.from === pluginState.focusedCompositeRange[0] &&
      selection.to === pluginState.focusedCompositeRange[1],
  );

  // 1. 当前为对象聚焦（NodeSelection 或复合分页符聚焦）
  if (selection instanceof NodeSelection || isCompositeFocused) {
    const unit = getBlockUnitAt(doc, selection.from);
    if (!unit && selection instanceof NodeSelection && selection.node.isInline) {
      const anchor = isBackward ? selection.to : selection.from;
      const edgePos = isBackward ? selection.from : selection.to;
      const $edge = doc.resolve(edgePos);
      const adj = isBackward ? $edge.nodeBefore : $edge.nodeAfter;
      if (adj && INLINE_ATOMIC_TYPES.has(adj.type.name)) {
        const nextHead = isBackward ? edgePos - adj.nodeSize : edgePos + adj.nodeSize;
        return {
          handled: true,
          selection: createNormalizedSelection(doc, anchor, nextHead),
          origin: {
            kind: "object",
            range: [selection.from, selection.to],
            fromObjectFocus: true,
            direction: isBackward ? -1 : 1,
          },
          focusedCompositeRange: null,
        };
      }
      if (isHorizontal && adj && adj.isText) {
        const nextHead = isBackward ? edgePos - 1 : edgePos + 1;
        return {
          handled: true,
          selection: createNormalizedSelection(doc, anchor, nextHead),
          origin: {
            kind: "object",
            range: [selection.from, selection.to],
            fromObjectFocus: true,
            direction: isBackward ? -1 : 1,
          },
          focusedCompositeRange: null,
        };
      }
      return { handled: true, selection: null };
    }

    if (!unit) return { handled: false, selection: null };

    const anchor = isBackward ? unit.to : unit.from;
    const edgePos = isBackward ? unit.from : unit.to;
    const origin: SelectionOriginMeta = {
      kind: "object",
      range: [unit.from, unit.to],
      fromObjectFocus: true,
      direction: isBackward ? -1 : 1,
    };

    if ((isBackward && edgePos <= bodyStart) || (!isBackward && edgePos >= doc.content.size)) {
      return { handled: true, selection: null };
    }

    const adjUnit = getAdjacentBlockUnit(doc, edgePos, isBackward ? -1 : 1);
    if (adjUnit) {
      const nextHead = isBackward ? adjUnit.from : adjUnit.to;
      return {
        handled: true,
        selection: createNormalizedSelection(doc, anchor, nextHead),
        origin,
        focusedCompositeRange: null,
      };
    }

    const $edge = doc.resolve(edgePos);
    const sibling = isBackward ? $edge.nodeBefore : $edge.nodeAfter;
    if (!sibling || sibling.type.name === "frontmatter") {
      return { handled: true, selection: null };
    }
    if (sibling.isTextblock) {
      const nextHead = isBackward ? edgePos - 1 : edgePos + 1;
      return {
        handled: true,
        selection: createNormalizedSelection(doc, anchor, nextHead),
        origin,
        focusedCompositeRange: null,
      };
    }
    const near = Selection.near(doc.resolve(isBackward ? edgePos - 1 : edgePos + 1), isBackward ? -1 : 1);
    return {
      handled: true,
      selection: createNormalizedSelection(doc, anchor, near.head),
      origin,
      focusedCompositeRange: null,
    };
  }

  if (!(selection instanceof TextSelection) && !(selection instanceof AtomicRangeSelection)) {
    return { handled: false, selection: null };
  }

  const { anchor, head, $head } = selection;
  const origin: SelectionOriginMeta =
    pluginState?.origin ?? { kind: "point", range: [anchor, anchor] };

  // 辅助：检查退选后是否刚好回到对象聚焦起点
  const buildResult = (
    nextAnchor: number,
    nextHead: number,
    nextOrigin: SelectionOriginMeta,
  ): KeyboardSelectionOutcome => {
    const f = Math.min(nextAnchor, nextHead);
    const t = Math.max(nextAnchor, nextHead);
    if (
      nextOrigin.kind === "object" &&
      nextOrigin.fromObjectFocus &&
      f === nextOrigin.range[0] &&
      t === nextOrigin.range[1]
    ) {
      const unit = getBlockUnitAt(doc, f);
      if (unit) {
        return {
          handled: true,
          selection: unit.composite
            ? createNormalizedSelection(doc, unit.from, unit.to)
            : NodeSelection.create(doc, unit.from),
          origin: nextOrigin,
          focusedCompositeRange: unit.composite ? [unit.from, unit.to] : null,
        };
      }
    }
    return {
      handled: true,
      selection: createNormalizedSelection(doc, nextAnchor, nextHead),
      origin: nextOrigin,
      focusedCompositeRange: null,
    };
  };

  // 2. head 在 ruby 内部（兜底）：水平扩选整块包住 ruby
  const rubyDepth = findEnclosingRubyDepth($head);
  if (rubyDepth > 0 && isHorizontal) {
    const rubyStart = $head.before(rubyDepth);
    const rubyEnd = $head.after(rubyDepth);
    const nextAnchor = selection.empty ? (isBackward ? rubyEnd : rubyStart) : anchor;
    const nextHead = isBackward ? rubyStart : rubyEnd;
    return buildResult(nextAnchor, nextHead, origin);
  }

  // 3. 水平扩选遇紧邻行内原子：一步整块跨越
  if (isHorizontal && $head.parent.isTextblock) {
    const adj = isBackward ? $head.nodeBefore : $head.nodeAfter;
    if (adj && INLINE_ATOMIC_TYPES.has(adj.type.name)) {
      const nextHead = isBackward ? head - adj.nodeSize : head + adj.nodeSize;
      return buildResult(anchor, nextHead, origin);
    }
  }

  // 4. head 当前停在块级外缘（非 textblock，如 F1 后 / F2 后 / F3 后）
  if (!$head.parent.isTextblock && rubyDepth < 0) {
    if ((isBackward && head <= bodyStart) || (!isBackward && head >= doc.content.size)) {
      return { handled: true, selection: null };
    }

    const adjUnit = getAdjacentBlockUnit(doc, head, isBackward ? -1 : 1);
    if (adjUnit) {
      const afterAtom = isBackward ? adjUnit.from : adjUnit.to;

      // 若是回退并且刚越过紧邻起点的最后一个对象，优先恢复跨块前的文字落点（规范第 5.2 节）
      const isRetreating = isBackward ? afterAtom >= anchor : afterAtom <= anchor;
      if (isRetreating && origin.kind === "point") {
        const $after = doc.resolve(afterAtom);
        const beyond = isBackward ? $after.nodeBefore : $after.nodeAfter;
        if (beyond?.isTextblock) {
          const textEdge = isBackward ? afterAtom - 1 : afterAtom + 1;
          const saved = origin.lastTextPosBeforeBlock;
          const restorePos =
            saved !== undefined && saved >= afterAtom - (isBackward ? beyond.nodeSize : 0) && saved <= afterAtom + (isBackward ? 0 : beyond.nodeSize)
              ? saved
              : textEdge;
          return buildResult(anchor, restorePos, { ...origin, lastTextPosBeforeBlock: undefined });
        }
      }
      return buildResult(anchor, afterAtom, origin);
    }

    const sibling = isBackward ? $head.nodeBefore : $head.nodeAfter;
    if (!sibling || sibling.type.name === "frontmatter") {
      return { handled: true, selection: null };
    }
    if (sibling.isTextblock) {
      const intoText = isBackward ? head - 1 : head + 1;
      return buildResult(anchor, intoText, origin);
    }
    const near = Selection.near(doc.resolve(isBackward ? head - 1 : head + 1), isBackward ? -1 : 1);
    return buildResult(anchor, near.head, origin);
  }

  // 5. head 在文本块边缘且相邻兄弟块为块级原子
  if ($head.parent.isTextblock && $head.depth >= 1) {
    const isAtEdge = isHorizontal
      ? isBackward
        ? $head.parentOffset === 0
        : $head.parentOffset === $head.parent.content.size
      : atTextblockEdge;
    if (isAtEdge) {
      const blockBoundary = isBackward ? $head.before() : $head.after();
      if (isBackward && blockBoundary <= bodyStart) {
        return { handled: true, selection: null };
      }

      const adjUnit = getAdjacentBlockUnit(doc, blockBoundary, isBackward ? -1 : 1);
      if (adjUnit) {
        // 规范第 5.2 节 4 步表：若从乙段开头 B 反向退回，第一步先撤回“跨进乙段开头”这一步，停在 F3 后（即 blockBoundary）
        const isRetreatingIntoAtomBoundary =
          !selection.empty &&
          (isBackward ? anchor < blockBoundary : anchor > blockBoundary);
        if (isRetreatingIntoAtomBoundary) {
          return buildResult(anchor, blockBoundary, origin);
        }

        // 否则从当前文本块向外跨过一个块级原子，并记录跨块前的文字落点
        const nextHead = isBackward ? adjUnit.from : adjUnit.to;
        const nextOrigin: SelectionOriginMeta = {
          ...origin,
          lastTextPosBeforeBlock:
            origin.lastTextPosBeforeBlock ?? (selection.empty ? head : origin.lastTextPosBeforeBlock),
        };
        return buildResult(anchor, nextHead, nextOrigin);
      }
    }
  }

  return { handled: false, selection: null };
}

/**
 * 正文全选（规范第 2.2 & 5.2 节）：跳过 frontmatter 与 Slides 首页隐藏配置，包含首尾对象。
 */
export function selectAllBodyContent(editor: Editor): boolean {
  const { state, view } = editor;
  const { doc } = state;
  const bodyStart = getBodyStartOffset(doc);
  if (bodyStart >= doc.content.size) return false;

  const firstBodyNode = doc.nodeAt(bodyStart);
  const from = firstBodyNode?.isTextblock ? bodyStart + 1 : bodyStart;
  const lastChild = doc.lastChild;
  const to =
    lastChild && lastChild.isTextblock && doc.content.size - lastChild.nodeSize >= bodyStart
      ? doc.content.size - 1
      : doc.content.size;

  if (from >= to) {
    // 唯一空段保持光标（规范第 5.2 节）
    view.dispatch(state.tr.setSelection(TextSelection.create(doc, from)).setMeta("addToHistory", false));
    return true;
  }

  const sel = createNormalizedSelection(doc, from, to);
  view.dispatch(
    state.tr
      .setSelection(sel)
      .setMeta("addToHistory", false)
      .setMeta(SET_SELECTION_ORIGIN_META, {
        origin: { kind: "point", range: [from, from], direction: 1 },
        focusedCompositeRange: null,
      }),
  );
  return true;
}

/**
 * Esc 取消范围或对象聚焦（规范第 5.2 节）：优先回到起点附近的文本光标。
 */
export function collapseSelectionOnEscape(editor: Editor): boolean {
  const { state, view } = editor;
  const { doc, selection } = state;
  const pluginState = atomicSelectionPluginKey.getState(state);
  const isCompositeFocused = Boolean(pluginState?.focusedCompositeRange);

  if (selection.empty && !(selection instanceof NodeSelection) && !isCompositeFocused) {
    return false;
  }

  const bodyStart = getBodyStartOffset(doc);
  const origin = pluginState?.origin;

  if (origin?.kind === "point") {
    const pos = Math.max(bodyStart, Math.min(origin.range[0], doc.content.size));
    const $p = doc.resolve(pos);
    if ($p.parent.isTextblock) {
      view.dispatch(
        state.tr
          .setSelection(TextSelection.create(doc, pos))
          .setMeta("addToHistory", false)
          .setMeta(SET_SELECTION_ORIGIN_META, { origin: null, focusedCompositeRange: null }),
      );
      return true;
    }
  }

  // 对象起点：先找前方最近文本末尾，再找后方文本开头
  const searchFrom = selection.from;
  let targetPos: number | null = null;
  let offset = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    const cFrom = offset;
    const cTo = offset + child.nodeSize;
    offset = cTo;
    if (cFrom < bodyStart) continue;
    if (cTo <= searchFrom && child.isTextblock) {
      targetPos = cTo - 1;
    }
  }
  if (targetPos === null) {
    offset = 0;
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i);
      const cFrom = offset;
      const cTo = offset + child.nodeSize;
      offset = cTo;
      if (cFrom < bodyStart) continue;
      if (cFrom >= selection.to && child.isTextblock) {
        targetPos = cFrom + 1;
        break;
      }
    }
  }

  if (targetPos !== null) {
    view.dispatch(
      state.tr
        .setSelection(TextSelection.create(doc, targetPos))
        .setMeta("addToHistory", false)
        .setMeta(SET_SELECTION_ORIGIN_META, { origin: null, focusedCompositeRange: null }),
    );
    return true;
  }

  // 正文没有任何文本位置时保留可见对象焦点，不创建空段（规范第 5.2 节）
  return true;
}
