import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  collectVisibleBlockEntries,
  hitTestEditorPoint,
  type PointerHitResult,
} from "./geometry";
import {
  AtomicRangeSelection,
  atomicSelectionPluginKey,
  createNormalizedSelection,
  findEnclosingRubyDepth,
  getBlockUnitAt,
  getBodyStartOffset,
  isProtectedBlockAtom,
  isSelectableBlockAtom,
  SET_SELECTION_ORIGIN_META,
} from "./model";

export type DragMode = "inline" | "block";

export interface DragSource {
  from: number;
  to: number;
  mode: DragMode;
  /** 是否源自独立块级对象直接起拖（松手取消时可恢复原选区） */
  directBlockAtom: boolean;
  /** 浮动预览展示的简短标签 */
  previewText: string;
}

export type DropIndicator =
  | { kind: "caret"; left: number; top: number; height: number }
  | { kind: "line"; left: number; top: number; width: number };

export type DropTarget =
  | {
      valid: true;
      mode: DragMode;
      pos: number;
      indicator: DropIndicator;
    }
  | {
      valid: false;
      reason: "outside" | "self" | "forbidden";
    };

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

/** Windows/Linux 用 Ctrl 复制，Mac 用 Option(Alt) 复制 */
export function isCopyModifierPressed(event: { ctrlKey?: boolean; altKey?: boolean }): boolean {
  return isMacPlatform() ? Boolean(event.altKey) : Boolean(event.ctrlKey);
}

/**
 * 依据文档结构判定当前选区属于“完整块级拖拽”还是“行内/跨段文本拖拽”：
 * - NodeSelection 选中块级节点 → block
 * - 复合块级原子聚焦（如 Slides 分页符 + slideFrontmatter）→ block
 * - 选区两端恰好落在文档顶层块边界（depth === 0）→ block
 * - 其余（段内部分/全部文字、跨段文字、行内对象）→ inline
 */
export function classifySelectionDragMode(
  doc: ProseMirrorNode,
  selection: Selection,
  focusedCompositeRange: [number, number] | null = null,
): DragMode {
  if (selection instanceof NodeSelection) {
    return selection.node.isBlock ? "block" : "inline";
  }
  if (
    focusedCompositeRange &&
    selection.from === focusedCompositeRange[0] &&
    selection.to === focusedCompositeRange[1]
  ) {
    return "block";
  }
  const $from = doc.resolve(selection.from);
  const $to = doc.resolve(selection.to);
  if ($from.depth === 0 && $to.depth === 0 && selection.to > selection.from) {
    return "block";
  }
  return "inline";
}

/** 为浮动预览生成简洁可读的文本摘要 */
export function buildDragPreviewText(doc: ProseMirrorNode, from: number, to: number, mode: DragMode): string {
  if (mode === "block") {
    const first = doc.nodeAt(from);
    if (first && from + first.nodeSize === to) {
      switch (first.type.name) {
        case "blockMath":
          return "∑ 块级公式";
        case "table":
          return "表格";
        case "codeBlock":
          return "代码块";
        case "horizontalRule":
          return "分隔线";
        case "toc":
          return "目录";
        case "image":
          return "图片";
      }
    }
    const unit = getBlockUnitAt(doc, from);
    if (unit?.composite && unit.from === from && unit.to === to) {
      return "幻灯片分页";
    }
  }

  let text = "";
  doc.nodesBetween(from, to, (node, pos) => {
    if (text.length >= 36) return false;
    if (node.isText && node.text) {
      const segFrom = Math.max(from, pos) - pos;
      const segTo = Math.min(to, pos + node.nodeSize) - pos;
      text += node.text.slice(segFrom, segTo);
      return false;
    }
    if (node.type.name === "inlineMath" || node.type.name === "blockMath") {
      text += " [公式] ";
      return false;
    }
    if (node.type.name === "image") {
      text += " [图片] ";
      return false;
    }
    if (node.type.name === "wikiLink") {
      text += String(node.attrs?.label || node.attrs?.target || "链接");
      return false;
    }
    return true;
  });

  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return mode === "block" ? "内容块" : "选中内容";
  return normalized.length > 28 ? `${normalized.slice(0, 28)}…` : normalized;
}

/**
 * 判断鼠标按下点是否落在当前浏览器可见选区矩形内（用于避免点击段尾空白处误触发拖动）
 */
function isPointInsideDomSelection(clientX: number, clientY: number): boolean {
  if (typeof window === "undefined") return false;
  const domSel = window.getSelection();
  if (!domSel || domSel.rangeCount === 0 || domSel.isCollapsed) return false;
  const pad = 2;
  for (let i = 0; i < domSel.rangeCount; i++) {
    const rects = domSel.getRangeAt(i).getClientRects();
    for (let j = 0; j < rects.length; j++) {
      const r = rects[j];
      if (r.width === 0 && r.height === 0) continue;
      if (
        clientX >= r.left - pad &&
        clientX <= r.right + pad &&
        clientY >= r.top - pad &&
        clientY <= r.bottom + pad
      ) {
        return true;
      }
    }
  }
  return false;
}

/** 判断鼠标点是否落在当前非空选区内部（同时支持普通文本选区、NodeSelection 与 AtomicRangeSelection） */
export function isPointInsideSelection(
  view: EditorView,
  hit: PointerHitResult | null,
  clientX: number,
  clientY: number,
): boolean {
  const sel = view.state.selection;
  if (sel.empty) return false;
  if (sel.constructor?.name === "CellSelection") return false;
  if (!hit) return false;

  if (hit.kind === "object") {
    return hit.from >= sel.from && hit.to <= sel.to;
  }
  if (hit.kind === "point") {
    if (hit.pos > sel.from && hit.pos < sel.to) return true;
    if (hit.pos === sel.from || hit.pos === sel.to) {
      return isPointInsideDomSelection(clientX, clientY);
    }
    return false;
  }
  // 空白缝隙：只有落在跨块选区内部（严格在 from 与 to 之间）才算选区内
  return hit.pos > sel.from && hit.pos < sel.to;
}

/**
 * 在鼠标按下时解析潜在的拖拽来源：
 * 1. 若命中已有非空选区内部 → 拖动整个选区（移动/复制）；
 * 2. 若未选中但直接按住独立块级原子对象（如块级公式、分隔线、目录等）→ 允许直接拖动该块；
 * 3. YAML Frontmatter、只读态、表格跨单元格选区禁止拖动。
 */
export function resolveDragSourceAtPoint(
  view: EditorView,
  startHit: PointerHitResult,
  clientX: number,
  clientY: number,
): DragSource | null {
  if (!view.editable) return null;
  const { doc, selection } = view.state;
  const bodyStart = getBodyStartOffset(doc);

  // 表格跨单元格选区保留表格自身逻辑
  if (selection.constructor?.name === "CellSelection") return null;

  // 1. 起点落在当前已有非空选区内
  if (!selection.empty && isPointInsideSelection(view, startHit, clientX, clientY)) {
    if (selection.from < bodyStart) return null;
    const pluginState = atomicSelectionPluginKey.getState(view.state);
    const mode = classifySelectionDragMode(doc, selection, pluginState?.focusedCompositeRange ?? null);
    return {
      from: selection.from,
      to: selection.to,
      mode,
      directBlockAtom: false,
      previewText: buildDragPreviewText(doc, selection.from, selection.to, mode),
    };
  }

  // 2. 允许直接拖动尚未选中的独立块级原子对象（不含普通文字与行内对象）
  if (startHit.kind === "object" && !startHit.inline && startHit.from >= bodyStart) {
    const unit = getBlockUnitAt(doc, startHit.from);
    if (unit && unit.from >= bodyStart) {
      return {
        from: unit.from,
        to: unit.to,
        mode: "block",
        directBlockAtom: true,
        previewText: buildDragPreviewText(doc, unit.from, unit.to, "block"),
      };
    }
  }

  return null;
}

/**
 * 解析当前鼠标位置对应的合法/非法落点与视觉指示器坐标
 */
export function resolveDropTarget(
  view: EditorView,
  clientX: number,
  clientY: number,
  source: DragSource,
  copyMode: boolean,
): DropTarget {
  const editorRect = view.dom.getBoundingClientRect();
  const scrollContainer = view.dom.closest(".tiptap-editor") as HTMLElement | null;
  const clipRect = scrollContainer ? scrollContainer.getBoundingClientRect() : editorRect;

  if (
    clientX < clipRect.left ||
    clientX > clipRect.right ||
    clientY < clipRect.top ||
    clientY > clipRect.bottom
  ) {
    return { valid: false, reason: "outside" };
  }

  const doc = view.state.doc;
  const bodyStart = getBodyStartOffset(doc);

  if (source.mode === "block") {
    const entries = collectVisibleBlockEntries(view);
    if (entries.length === 0) {
      return { valid: false, reason: "forbidden" };
    }

    let pos = entries[entries.length - 1].to;
    let lineTop = entries[entries.length - 1].bottom + 4;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const midY = (entry.top + entry.bottom) / 2;
      if (clientY < midY) {
        pos = entry.from;
        const prev = i > 0 ? entries[i - 1] : null;
        lineTop = prev ? (prev.bottom + entry.top) / 2 : Math.max(clipRect.top + 2, entry.top - 4);
        break;
      }
      if (i === entries.length - 1) {
        pos = entry.to;
        lineTop = Math.min(clipRect.bottom - 2, entry.bottom + 4);
      }
    }

    if (pos < bodyStart) {
      return { valid: false, reason: "forbidden" };
    }
    if (!copyMode && pos >= source.from && pos <= source.to) {
      return { valid: false, reason: "self" };
    }

    // 横线对齐正文宽度
    const contentLeft = Math.max(clipRect.left + 8, editorRect.left + 4);
    const contentRight = Math.min(clipRect.right - 8, editorRect.right - 4);
    return {
      valid: true,
      mode: "block",
      pos,
      indicator: {
        kind: "line",
        left: contentLeft,
        top: lineTop,
        width: Math.max(40, contentRight - contentLeft),
      },
    };
  }

  // 行内/跨段拖拽：精确到字符，遇到行内原子按左右半边落前/落后，禁止插进对象内部
  const hit = hitTestEditorPoint(view, clientX, clientY, { tableAsObject: false });
  if (!hit) {
    return { valid: false, reason: "forbidden" };
  }

  let pos: number | null = null;
  if (hit.kind === "object") {
    if (!hit.inline) {
      return { valid: false, reason: "forbidden" };
    }
    if (hit.dom) {
      const r = hit.dom.getBoundingClientRect();
      const midX = (r.left + r.right) / 2;
      pos = clientX < midX ? hit.from : hit.to;
    } else {
      pos = hit.from;
    }
  } else if (hit.kind === "point") {
    pos = hit.pos;
  } else {
    // 缝隙：吸附到较近一侧的文本块边缘
    const chosen =
      hit.prev && hit.next
        ? clientY < (hit.prev.bottom + hit.next.top) / 2
          ? hit.prev
          : hit.next
        : hit.next ?? hit.prev;
    if (chosen && chosen.kind === "textblock") {
      pos = chosen === hit.prev ? chosen.to - 1 : chosen.from + 1;
    } else {
      return { valid: false, reason: "forbidden" };
    }
  }

  if (pos === null || pos < bodyStart || pos > doc.content.size) {
    return { valid: false, reason: "forbidden" };
  }

  const $pos = doc.resolve(pos);
  // 禁止插入 Ruby 内部：按偏移吸附到 Ruby 外缘
  const rubyDepth = findEnclosingRubyDepth($pos);
  if (rubyDepth > 0) {
    const rFrom = $pos.before(rubyDepth);
    const rTo = $pos.after(rubyDepth);
    pos = pos - rFrom <= rTo - pos ? rFrom : rTo;
  } else if (!$pos.parent.isTextblock) {
    return { valid: false, reason: "forbidden" };
  }

  if (!copyMode && pos >= source.from && pos <= source.to) {
    return { valid: false, reason: "self" };
  }

  let indicator: DropIndicator;
  try {
    const coords = view.coordsAtPos(pos);
    indicator = {
      kind: "caret",
      left: coords.left,
      top: coords.top,
      height: Math.max(16, coords.bottom - coords.top),
    };
  } catch {
    return { valid: false, reason: "forbidden" };
  }

  return {
    valid: true,
    mode: "inline",
    pos,
    indicator,
  };
}

/**
 * 纯 ProseMirror 事务执行拖拽移动或复制：
 * - 单条 Transaction（Ctrl+Z 一次完整撤销，Ctrl+Y 一次完整重做）；
 * - 直接复用 ProseMirror Slice，保留所有行内格式（粗体/斜体/Color/Hilite/Ruby/行内公式/WikiLink/图片）与块级结构；
 * - 完成后保持选中刚刚移动或复制的内容；
 * - 不自动增删空格、标点或换行。
 */
export function executeDragDropTransaction(
  view: EditorView,
  source: Pick<DragSource, "from" | "to" | "mode">,
  targetPos: number,
  copyMode: boolean,
): boolean {
  const { state } = view;
  const { doc } = state;
  const bodyStart = getBodyStartOffset(doc);

  if (source.from < bodyStart || source.to > doc.content.size || source.to <= source.from) {
    return false;
  }
  if (targetPos < bodyStart || targetPos > doc.content.size) {
    return false;
  }
  if (!copyMode && targetPos >= source.from && targetPos <= source.to) {
    return false;
  }

  const slice = doc.slice(source.from, source.to);
  if (slice.size === 0) return false;

  const tr = state.tr;
  let insertPos = targetPos;

  if (!copyMode) {
    tr.delete(source.from, source.to);
    insertPos = tr.mapping.map(targetPos);
  }

  // 安全钳制映射后的落点
  const nextBodyStart = getBodyStartOffset(tr.doc);
  insertPos = Math.max(nextBodyStart, Math.min(insertPos, tr.doc.content.size));

  const stepIndexBeforeInsert = tr.steps.length;
  if (source.mode === "block" && slice.openStart === 0 && slice.openEnd === 0) {
    tr.insert(insertPos, slice.content);
  } else {
    tr.replace(insertPos, insertPos, slice);
  }

  if (!tr.docChanged) return false;

  // 精确计算插入后新内容的文档区间，保持选中
  let newFrom = insertPos;
  let newTo = insertPos;
  const insertMap = tr.mapping.maps[stepIndexBeforeInsert];
  if (insertMap) {
    let found = false;
    insertMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      if (!found) {
        newFrom = newStart;
        newTo = newEnd;
        found = true;
      } else {
        newFrom = Math.min(newFrom, newStart);
        newTo = Math.max(newTo, newEnd);
      }
    });
  } else {
    newTo = Math.min(tr.doc.content.size, insertPos + slice.content.size);
  }

  const clampedFrom = Math.max(nextBodyStart, Math.min(newFrom, tr.doc.content.size));
  const clampedTo = Math.max(clampedFrom, Math.min(newTo, tr.doc.content.size));

  // 决定最终选区：块级单个原子对象或复合分页聚焦保持对象选区，其余保持精确范围选区
  let nextSelection: Selection;
  let focusedCompositeRange: [number, number] | null = null;
  if (source.mode === "block") {
    const unit = getBlockUnitAt(tr.doc, clampedFrom);
    if (unit && unit.from === clampedFrom && unit.to === clampedTo) {
      if (unit.composite) {
        nextSelection = createNormalizedSelection(tr.doc, clampedFrom, clampedTo, {
          preferObjectFocus: true,
        });
        focusedCompositeRange = [clampedFrom, clampedTo];
      } else if (isSelectableBlockAtom(unit.node) || isProtectedBlockAtom(unit.node)) {
        nextSelection = NodeSelection.create(tr.doc, clampedFrom);
      } else {
        nextSelection = createNormalizedSelection(tr.doc, clampedFrom, clampedTo);
      }
    } else {
      const node = tr.doc.nodeAt(clampedFrom);
      if (node && clampedFrom + node.nodeSize === clampedTo && isSelectableBlockAtom(node)) {
        nextSelection = NodeSelection.create(tr.doc, clampedFrom);
      } else {
        nextSelection = createNormalizedSelection(tr.doc, clampedFrom, clampedTo);
      }
    }
  } else {
    nextSelection = createNormalizedSelection(tr.doc, clampedFrom, clampedTo);
  }

  tr.setSelection(nextSelection);
  tr.setMeta(SET_SELECTION_ORIGIN_META, {
    origin:
      nextSelection instanceof NodeSelection || focusedCompositeRange
        ? { kind: "object", range: [clampedFrom, clampedTo], fromObjectFocus: true, direction: 1 }
        : { kind: "point", range: [clampedFrom, clampedFrom] },
    focusedCompositeRange,
  });
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * 拖拽视觉反馈控制器（浮动预览 + 复制 `+` 徽标 + 2px 主题色竖线/横线落点指示器 + 光标态）
 */
export class DragOverlayController {
  private ghostEl: HTMLDivElement | null = null;
  private copyBadgeEl: HTMLSpanElement | null = null;
  private indicatorEl: HTMLDivElement | null = null;
  private active = false;

  start(previewText: string, clientX: number, clientY: number, copyMode: boolean): void {
    if (typeof document === "undefined") return;
    this.destroy();
    this.active = true;

    const ghost = document.createElement("div");
    ghost.className = "tydora-drag-ghost";
    ghost.setAttribute("aria-hidden", "true");

    const textSpan = document.createElement("span");
    textSpan.className = "tydora-drag-ghost-text";
    textSpan.textContent = previewText;
    ghost.appendChild(textSpan);

    const badge = document.createElement("span");
    badge.className = "tydora-drag-copy-badge";
    badge.textContent = "+";
    badge.hidden = !copyMode;
    ghost.appendChild(badge);

    const indicator = document.createElement("div");
    indicator.className = "tydora-drop-indicator";
    indicator.hidden = true;
    indicator.setAttribute("aria-hidden", "true");

    document.body.appendChild(ghost);
    document.body.appendChild(indicator);

    this.ghostEl = ghost;
    this.copyBadgeEl = badge;
    this.indicatorEl = indicator;

    this.update(clientX, clientY, copyMode, { valid: false, reason: "self" });
  }

  update(clientX: number, clientY: number, copyMode: boolean, target: DropTarget): void {
    if (!this.active || typeof document === "undefined") return;

    if (this.ghostEl) {
      this.ghostEl.style.transform = `translate3d(${Math.round(clientX + 14)}px, ${Math.round(clientY + 16)}px, 0)`;
      this.ghostEl.classList.toggle("is-copy", copyMode);
      this.ghostEl.classList.toggle("is-invalid", !target.valid);
    }
    if (this.copyBadgeEl) {
      this.copyBadgeEl.hidden = !copyMode;
    }

    if (this.indicatorEl) {
      if (target.valid) {
        this.indicatorEl.hidden = false;
        if (target.indicator.kind === "caret") {
          this.indicatorEl.className = "tydora-drop-indicator is-caret";
          this.indicatorEl.style.left = `${Math.round(target.indicator.left)}px`;
          this.indicatorEl.style.top = `${Math.round(target.indicator.top)}px`;
          this.indicatorEl.style.height = `${Math.round(target.indicator.height)}px`;
          this.indicatorEl.style.width = "2px";
        } else {
          this.indicatorEl.className = "tydora-drop-indicator is-line";
          this.indicatorEl.style.left = `${Math.round(target.indicator.left)}px`;
          this.indicatorEl.style.top = `${Math.round(target.indicator.top - 1)}px`;
          this.indicatorEl.style.width = `${Math.round(target.indicator.width)}px`;
          this.indicatorEl.style.height = "2px";
        }
      } else {
        this.indicatorEl.hidden = true;
      }
    }

    document.body.classList.add("tydora-is-dragging-content");
    document.body.classList.toggle("tydora-drag-cursor-copy", target.valid && copyMode);
    document.body.classList.toggle("tydora-drag-cursor-move", target.valid && !copyMode);
    document.body.classList.toggle("tydora-drag-cursor-forbidden", !target.valid);
  }

  destroy(): void {
    this.active = false;
    this.ghostEl?.remove();
    this.indicatorEl?.remove();
    this.ghostEl = null;
    this.copyBadgeEl = null;
    this.indicatorEl = null;
    if (typeof document !== "undefined") {
      document.body.classList.remove(
        "tydora-is-dragging-content",
        "tydora-drag-cursor-copy",
        "tydora-drag-cursor-move",
        "tydora-drag-cursor-forbidden",
      );
    }
  }
}

export { AtomicRangeSelection };
