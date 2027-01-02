import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import {
  findEnclosingRubyDepth,
  getBlockUnitAt,
  getBodyStartOffset,
  INLINE_ATOMIC_TYPES,
  isSelectableBlockAtom,
  type RangeEndpointTarget,
} from "./model";

export interface VisibleBlockEntry {
  kind: "atom" | "textblock" | "table" | "container";
  from: number;
  to: number;
  top: number;
  bottom: number;
  /** 细分隔线等窄元素用于指针命中的扩展热区（上下各 ≤ 4px，不越过相邻间隙中线） */
  hitTop: number;
  hitBottom: number;
  dom: Element;
  node: ProseMirrorNode;
}

export type PointerHitResult =
  | { kind: "object"; from: number; to: number; inline: boolean; dom?: Element }
  | { kind: "point"; pos: number }
  | {
      kind: "gap";
      pos: number;
      prev: VisibleBlockEntry | null;
      next: VisibleBlockEntry | null;
    };

const INLINE_OBJECT_SELECTOR = [
  "span.md-ruby",
  "span.tiptap-mathematics-render",
  "a.wiki-link",
  ".image-node-view",
  "img",
].join(", ");

const CONTROL_SELECTOR = [
  "button",
  "input",
  "textarea",
  "select",
  ".fm-dashboard-wrapper",
  ".slide-separator-settings",
  ".image-resize-handle",
  ".image-hover-toolbar",
  ".code-block-toolbar",
  ".table-floating-toolbar",
].join(", ");

export function isIndependentControlTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(CONTROL_SELECTOR));
}

export function isTocEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(".toc-entry"));
}

/**
 * 向上查找命中的行内原子对象（`ruby` / `inlineMath` / `image` / `wikiLink`）。
 */
export function findInlineObjectAtElement(
  view: EditorView,
  target: EventTarget | null,
): { from: number; to: number; node: ProseMirrorNode; dom: Element } | null {
  const el =
    target instanceof Element
      ? target.closest(INLINE_OBJECT_SELECTOR)
      : target instanceof Node
        ? target.parentElement?.closest(INLINE_OBJECT_SELECTOR) ?? null
        : null;
  if (!el || !view.dom.contains(el)) return null;

  let rawPos: number;
  try {
    rawPos = view.posAtDOM(el, 0);
  } catch {
    return null;
  }

  const doc = view.state.doc;
  const clamped = Math.max(0, Math.min(rawPos, doc.content.size));
  const $p = doc.resolve(clamped);
  const rubyDepth = findEnclosingRubyDepth($p);
  if (rubyDepth > 0) {
    return {
      from: $p.before(rubyDepth),
      to: $p.after(rubyDepth),
      node: $p.node(rubyDepth),
      dom: el,
    };
  }

  for (const cand of [clamped, clamped - 1, clamped + 1]) {
    if (cand < 0 || cand >= doc.content.size) continue;
    const node = doc.nodeAt(cand);
    if (node && INLINE_ATOMIC_TYPES.has(node.type.name)) {
      return { from: cand, to: cand + node.nodeSize, node, dom: el };
    }
  }
  return null;
}

/**
 * 按阅读顺序收集所有顶层可见块（规范第 4.2 节）：
 * - 跳过文档 `frontmatter` 与 Slides 首页隐藏配置；
 * - Slides 后续页可见分页符与紧随的 `slideFrontmatter` 合并为单个 `atom` 条目；
 * - 细分隔线（高度 < 12px）上下各扩展至多 4 CSS px 命中带，且不越过相邻块间隙中线。
 */
export function collectVisibleBlockEntries(view: EditorView): VisibleBlockEntry[] {
  const doc = view.state.doc;
  const bodyStart = getBodyStartOffset(doc);
  const entries: VisibleBlockEntry[] = [];

  let offset = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    const childFrom = offset;
    const childTo = offset + child.nodeSize;
    offset = childTo;

    if (childFrom < bodyStart) continue;
    if (child.type.name === "frontmatter") continue;

    // 紧跟在可见分页符后的 slideFrontmatter 已经并入前一个分页符复合对象
    if (child.type.name === "slideFrontmatter") {
      const prev = entries[entries.length - 1];
      if (prev && prev.kind === "atom" && prev.to === childTo) continue;
    }

    const dom = view.nodeDOM(childFrom);
    if (!(dom instanceof Element)) continue;
    const rect = dom.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;

    if (isSelectableBlockAtom(child)) {
      const unit = getBlockUnitAt(doc, childFrom);
      const from = unit ? unit.from : childFrom;
      const to = unit ? unit.to : childTo;
      entries.push({
        kind: "atom",
        from,
        to,
        top: rect.top,
        bottom: rect.bottom,
        hitTop: rect.top,
        hitBottom: rect.bottom,
        dom,
        node: child,
      });
    } else if (child.type.name === "table") {
      entries.push({
        kind: "table",
        from: childFrom,
        to: childTo,
        top: rect.top,
        bottom: rect.bottom,
        hitTop: rect.top,
        hitBottom: rect.bottom,
        dom,
        node: child,
      });
    } else if (child.isTextblock) {
      entries.push({
        kind: "textblock",
        from: childFrom,
        to: childTo,
        top: rect.top,
        bottom: rect.bottom,
        hitTop: rect.top,
        hitBottom: rect.bottom,
        dom,
        node: child,
      });
    } else {
      entries.push({
        kind: "container",
        from: childFrom,
        to: childTo,
        top: rect.top,
        bottom: rect.bottom,
        hitTop: rect.top,
        hitBottom: rect.bottom,
        dom,
        node: child,
      });
    }
  }

  // 细分隔线上下各扩至多 4 CSS px 命中带，且不穿过相邻块间隙中线（规范第 4.2.1 节）
  for (let i = 0; i < entries.length; i++) {
    const cur = entries[i];
    if (cur.kind !== "atom" || cur.node.type.name !== "horizontalRule") continue;
    const height = cur.bottom - cur.top;
    if (height >= 12) continue;
    const prev = i > 0 ? entries[i - 1] : null;
    const next = i + 1 < entries.length ? entries[i + 1] : null;
    const maxTop = prev ? Math.max(cur.top - 4, (prev.bottom + cur.top) / 2) : cur.top - 4;
    const maxBottom = next ? Math.min(cur.bottom + 4, (cur.bottom + next.top) / 2) : cur.bottom + 4;
    cur.hitTop = Math.min(cur.top, maxTop);
    cur.hitBottom = Math.max(cur.bottom, maxBottom);
  }

  return entries;
}

/**
 * 在已命中的文本块或容器块内解析字符间隙位置，严格钳制在 `[entry.from, entry.to]` 内部，
 * 绝不因为 `posAtCoords` 的误差跳到其他块或文首（规范第 4.2.3 & 4.2.4 节）。
 */
function resolveInsideBlock(
  view: EditorView,
  entry: VisibleBlockEntry,
  clientX: number,
  clientY: number,
): PointerHitResult {
  // 1. 先检查块内行内对象的完整盒子（含 Ruby 上方读音与盒内留白）
  const inlineEls = entry.dom.querySelectorAll(INLINE_OBJECT_SELECTOR);
  for (let i = 0; i < inlineEls.length; i++) {
    const el = inlineEls[i];
    const r = el.getBoundingClientRect();
    // Ruby 读音通过 ::after 绝对定位在上方约 0.55em，适当纳入上方读音区
    const extraTop = el.classList.contains("md-ruby") ? Math.max(10, r.height * 0.55) : 0;
    if (
      clientX >= r.left &&
      clientX <= r.right &&
      clientY >= r.top - extraTop &&
      clientY <= r.bottom
    ) {
      const hit = findInlineObjectAtElement(view, el);
      if (hit) {
        return { kind: "object", from: hit.from, to: hit.to, inline: true, dom: el };
      }
    }
  }

  // 2. 用 posAtCoords 在当前块内求最近字符间隙，并严格钳制到当前块边界内
  const clampedY = Math.max(entry.top + 1, Math.min(clientY, entry.bottom - 1));
  const coords = view.posAtCoords({ left: clientX, top: clampedY });
  const minPos = entry.kind === "textblock" ? entry.from + 1 : entry.from;
  const maxPos = entry.kind === "textblock" ? entry.to - 1 : entry.to;

  if (coords && typeof coords.pos === "number") {
    let pos = Math.max(minPos, Math.min(coords.pos, maxPos));
    const $p = view.state.doc.resolve(pos);
    // 若落在嵌套块级原子上（如引用块内的公式块或分隔线），按对象返回
    if (!$p.parent.isTextblock) {
      if ($p.nodeAfter && isSelectableBlockAtom($p.nodeAfter)) {
        const unit = getBlockUnitAt(view.state.doc, pos);
        if (unit) return { kind: "object", from: unit.from, to: unit.to, inline: false };
      }
      if ($p.nodeBefore && isSelectableBlockAtom($p.nodeBefore)) {
        const unit = getBlockUnitAt(view.state.doc, pos - $p.nodeBefore.nodeSize);
        if (unit) return { kind: "object", from: unit.from, to: unit.to, inline: false };
      }
    }
    // 若落在 ruby 内部，按 ruby 对象返回
    const rubyDepth = findEnclosingRubyDepth($p);
    if (rubyDepth > 0) {
      return {
        kind: "object",
        from: $p.before(rubyDepth),
        to: $p.after(rubyDepth),
        inline: true,
      };
    }
    // 确保返回的位置落在合法文本位置
    if (!$p.parent.isTextblock && entry.kind === "textblock") {
      pos = pos <= entry.from ? minPos : maxPos;
    }
    return { kind: "point", pos };
  }

  // 兜底：按水平左右落到当前块首/尾
  const rect = entry.dom.getBoundingClientRect();
  return { kind: "point", pos: clientX <= (rect.left + rect.right) / 2 ? minPos : maxPos };
}

/**
 * 严格单调的屏幕坐标 → 文档目标映射（规范第 4.2 节）。
 */
export function hitTestEditorPoint(
  view: EditorView,
  clientX: number,
  clientY: number,
  opts?: { tableAsObject?: boolean },
): PointerHitResult | null {
  const entries = collectVisibleBlockEntries(view);
  if (entries.length === 0) {
    return { kind: "point", pos: getBodyStartOffset(view.state.doc) };
  }

  // 1. 高于首块：落到首块起点之前（正文起点）
  const first = entries[0];
  if (clientY < first.hitTop) {
    const startPos = first.kind === "textblock" ? first.from + 1 : first.from;
    return { kind: "gap", pos: startPos, prev: null, next: first };
  }

  // 2. 低于末块：落到末块终点之后（正文末尾）
  const last = entries[entries.length - 1];
  if (clientY > last.hitBottom) {
    const endPos = last.kind === "textblock" ? last.to - 1 : last.to;
    return { kind: "gap", pos: endPos, prev: last, next: null };
  }

  // 3. 按单调顺序匹配命中的块或块间空白
  for (let i = 0; i < entries.length; i++) {
    const cur = entries[i];
    if (clientY >= cur.hitTop && clientY <= cur.hitBottom) {
      if (cur.kind === "atom") {
        return { kind: "object", from: cur.from, to: cur.to, inline: false, dom: cur.dom };
      }
      if (cur.kind === "table" && opts?.tableAsObject) {
        return { kind: "object", from: cur.from, to: cur.to, inline: false, dom: cur.dom };
      }
      return resolveInsideBlock(view, cur, clientX, clientY);
    }

    const next = entries[i + 1];
    if (next && clientY > cur.hitBottom && clientY < next.hitTop) {
      // 块间空白：具体落点交由调用方按 drag / click 规则（规范第 4.2.2 节）裁决
      const boundary = cur.to;
      return { kind: "gap", pos: boundary, prev: cur, next };
    }
  }

  return { kind: "point", pos: last.kind === "textblock" ? last.to - 1 : last.to };
}

/**
 * 将 `PointerHitResult`（含块间空白）按规范第 4.2.2 节转换为用于范围计算的 `RangeEndpointTarget`。
 */
export function hitResultToDragTarget(
  hit: PointerHitResult,
  originRange: [number, number],
): RangeEndpointTarget {
  if (hit.kind === "object") {
    return { kind: "object", from: hit.from, to: hit.to };
  }
  if (hit.kind === "point") {
    return { kind: "point", pos: hit.pos };
  }

  // 拖选经过两块之间的空白：停在两块之间，绝不提前把下一块选进来（规范第 4.2.2 节）
  const { prev, next } = hit;
  const originStart = originRange[0];
  const originEnd = originRange[1];

  if (!prev && next) {
    return { kind: "point", pos: next.kind === "textblock" ? next.from + 1 : next.from };
  }
  if (prev && !next) {
    return { kind: "point", pos: prev.kind === "textblock" ? prev.to - 1 : prev.to };
  }
  if (!prev || !next) {
    return { kind: "point", pos: hit.pos };
  }

  // 两个对象间取共享边界
  if (prev.kind === "atom" && next.kind === "atom") {
    return { kind: "point", pos: prev.to };
  }

  // 文本与对象间：取对象外缘；若该缝隙恰与文字起点相邻则回到原文字起点
  if (prev.kind === "textblock" && next.kind === "atom") {
    if (originStart >= prev.from && originEnd <= prev.to) {
      return { kind: "point", pos: prev.to - 1 };
    }
    return { kind: "point", pos: next.from };
  }
  if (prev.kind === "atom" && next.kind === "textblock") {
    if (originStart >= next.from && originEnd <= next.to) {
      return { kind: "point", pos: next.from + 1 };
    }
    return { kind: "point", pos: prev.to };
  }

  // 两个文本块间：取靠起点一侧的段尾或段首
  if (originEnd <= prev.to) {
    return { kind: "point", pos: prev.kind === "textblock" ? prev.to - 1 : prev.to };
  }
  if (originStart >= next.from) {
    return { kind: "point", pos: next.kind === "textblock" ? next.from + 1 : next.from };
  }
  return { kind: "point", pos: prev.to };
}
