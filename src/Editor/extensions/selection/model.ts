import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, PluginKey, Selection, SelectionRange, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** 受两段式 Backspace / Delete 保护的块级原子节点类型 */
export const PROTECTED_BLOCK_ATOM_TYPES = new Set([
  "horizontalRule",
  "slideFrontmatter",
  "blockMath",
  "toc",
]);

/** 范围选区覆盖时需绘制统一 `.pm-range-selected` 底色的原子节点类型 */
export const RANGE_SELECTED_ATOM_TYPES = new Set([
  "horizontalRule",
  "slideFrontmatter",
  "blockMath",
  "inlineMath",
  "toc",
  "image",
  "wikiLink",
]);

/** 行内原子 / 伪原子节点类型（在选区维度不可分割） */
export const INLINE_ATOMIC_TYPES = new Set([
  "inlineMath",
  "ruby",
  "image",
  "wikiLink",
]);

export const atomicSelectionPluginKey = new PluginKey<AtomicSelectionPluginState>("atomicSelection");

export interface SelectionOriginMeta {
  /** 起点类型：从文本点起步，还是从单个/复合对象起步 */
  kind: "point" | "object";
  /** 起点区间：point 时为 [pos, pos]，object 时为 [from, to] */
  range: [number, number];
  /** 若由对象聚焦（NodeSelection / 复合聚焦）发起，退回原对象时恢复聚焦态 */
  fromObjectFocus?: boolean;
  /** 最近一次从文本块跨入块级原子前的文本位置（用于对称退回） */
  lastTextPosBeforeBlock?: number;
  /** 方向记忆（仅用于对象起拖回到原点或等距吸附） */
  direction?: 1 | -1;
}

export interface AtomicSelectionPluginState {
  origin: SelectionOriginMeta | null;
  /** 复合对象（如 Slides 可见分页符 + slideFrontmatter）处于对象聚焦态时的精确区间 */
  focusedCompositeRange: [number, number] | null;
  /** 编辑器当前是否处于聚焦态（用于失焦时给普通文本投影统一的淡色失焦选区） */
  focused: boolean;
}

export const SET_SELECTION_ORIGIN_META = "tydoraSelectionOrigin";
export const SET_EDITOR_FOCUSED_META = "tydoraEditorFocused";

/**
 * 块级原子边界范围选区（规范第 3.2 节）：
 * 允许任意一端精准停在块级原子外缘（如连续多个 blockMath 之间），
 * `visible = true` 保证普通文字与链接始终由浏览器原生 `::selection` 绘制，高度恒定无跳变。
 */
export class AtomicRangeSelection extends Selection {
  constructor($anchor: ResolvedPos, $head: ResolvedPos) {
    const $from = $anchor.pos <= $head.pos ? $anchor : $head;
    const $to = $anchor.pos <= $head.pos ? $head : $anchor;
    super($anchor, $head, [new SelectionRange($from, $to)]);
    this.visible = true;
  }

  map(doc: ProseMirrorNode, mapping: { map: (pos: number, assoc?: number) => number }): Selection {
    const anchor = mapping.map(this.anchor);
    const head = mapping.map(this.head);
    return createNormalizedSelection(doc, anchor, head);
  }

  eq(other: Selection): boolean {
    return (
      other instanceof AtomicRangeSelection &&
      other.anchor === this.anchor &&
      other.head === this.head
    );
  }

  toJSON() {
    return { type: "atomicRange", anchor: this.anchor, head: this.head };
  }

  static fromJSON(doc: ProseMirrorNode, json: { anchor: number; head: number }): Selection {
    if (typeof json.anchor !== "number" || typeof json.head !== "number") {
      throw new RangeError("Invalid input for AtomicRangeSelection.fromJSON");
    }
    return createNormalizedSelection(doc, json.anchor, json.head);
  }
}

try {
  Selection.jsonID("atomicRange", AtomicRangeSelection);
} catch {
  // 允许测试环境热重载时重复执行模块初始化
}

export function isProtectedBlockAtom(node: ProseMirrorNode | null | undefined): boolean {
  return Boolean(node && PROTECTED_BLOCK_ATOM_TYPES.has(node.type.name));
}

export function isSelectableBlockAtom(node: ProseMirrorNode | null | undefined): boolean {
  return Boolean(
    node &&
      node.isBlock &&
      !node.isTextblock &&
      node.type.name !== "frontmatter" &&
      (PROTECTED_BLOCK_ATOM_TYPES.has(node.type.name) ||
        (node.isAtom && NodeSelection.isSelectable(node))),
  );
}

export function findEnclosingRubyDepth($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "ruby") return d;
  }
  return -1;
}

export function findEnclosingTableDepth($pos: ResolvedPos): number {
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "table") return d;
  }
  return -1;
}

/**
 * 判断 pos 处是否为 Slides 首页隐藏的起始 `---`（紧随 `slideFrontmatter`）。
 * 规范第 2.2 节：首页隐藏 `---` 与其 `slideFrontmatter` 属于受保护前缀，位于正文可选区间之前。
 */
export function isFirstPageConfigOpening(doc: ProseMirrorNode, pos: number): boolean {
  const firstBodyOffset = doc.firstChild?.type.name === "frontmatter" ? doc.firstChild.nodeSize : 0;
  if (pos !== firstBodyOffset) return false;
  const node = doc.nodeAt(pos);
  if (node?.type.name !== "horizontalRule" || node.attrs.marker !== "---") return false;
  const next = doc.nodeAt(pos + node.nodeSize);
  return next?.type.name === "slideFrontmatter";
}

/**
 * 正文可选区间的合法起点（规范第 2.2 & 3.1 节）：
 * 跳过文档级 `frontmatter`，并在 Slides 文档中一并跳过首页隐藏的 `---` + `slideFrontmatter`。
 */
export function getBodyStartOffset(doc: ProseMirrorNode): number {
  let offset = 0;
  if (doc.firstChild?.type.name === "frontmatter") {
    offset += doc.firstChild.nodeSize;
  }
  if (isFirstPageConfigOpening(doc, offset)) {
    const hr = doc.nodeAt(offset);
    if (hr) {
      offset += hr.nodeSize;
      const sf = doc.nodeAt(offset);
      if (sf?.type.name === "slideFrontmatter") {
        offset += sf.nodeSize;
      }
    }
  }
  return offset;
}

export interface SelectableUnit {
  from: number;
  to: number;
  /** 是否为复合对象（例如 Slides 可见分页符 `---` + 紧随的 `slideFrontmatter`） */
  composite: boolean;
  /** 首个主节点 */
  node: ProseMirrorNode;
}

/**
 * 若 `pos` 处是一个可见块级原子（或复合对象的主节点），返回其完整可选区间 `[from, to)`。
 * 规范第 2.2 节：
 * - 后续页可见分页符 `horizontalRule(marker="---")` 与紧随的 `slideFrontmatter` 合为一个复合单位；
 * - 紧随 `horizontalRule` 之后的 `slideFrontmatter` 没有独立停靠位，映射到所属分页符复合单位。
 */
export function getBlockUnitAt(doc: ProseMirrorNode, pos: number): SelectableUnit | null {
  const bodyStart = getBodyStartOffset(doc);
  if (pos < bodyStart || pos >= doc.content.size) return null;
  const node = doc.nodeAt(pos);
  if (!node || !isSelectableBlockAtom(node)) return null;

  if (node.type.name === "horizontalRule") {
    const afterPos = pos + node.nodeSize;
    const next = afterPos < doc.content.size ? doc.nodeAt(afterPos) : null;
    if (node.attrs.marker === "---" && next?.type.name === "slideFrontmatter") {
      return { from: pos, to: afterPos + next.nodeSize, composite: true, node };
    }
    return { from: pos, to: afterPos, composite: false, node };
  }

  if (node.type.name === "slideFrontmatter") {
    const $pos = doc.resolve(pos);
    const before = $pos.nodeBefore;
    if (before?.type.name === "horizontalRule" && before.attrs.marker === "---") {
      const hrPos = pos - before.nodeSize;
      if (hrPos >= bodyStart) {
        return { from: hrPos, to: pos + node.nodeSize, composite: true, node: before };
      }
      return null;
    }
    return { from: pos, to: pos + node.nodeSize, composite: false, node };
  }

  return { from: pos, to: pos + node.nodeSize, composite: false, node };
}

/**
 * 检查块边界 `boundaryPos` 紧邻的块级原子单位（按 `dir` 向前 -1 或向后 +1）。
 */
export function getAdjacentBlockUnit(
  doc: ProseMirrorNode,
  boundaryPos: number,
  dir: -1 | 1,
): SelectableUnit | null {
  const bodyStart = getBodyStartOffset(doc);
  if (boundaryPos < bodyStart || boundaryPos > doc.content.size) return null;
  const $pos = doc.resolve(boundaryPos);
  const sibling = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter;
  if (!sibling || !isSelectableBlockAtom(sibling)) return null;
  const nodePos = dir < 0 ? boundaryPos - sibling.nodeSize : boundaryPos;
  return getBlockUnitAt(doc, nodePos);
}

/**
 * 校正任意 `(anchor, head)` 端点，确保满足规范第 3.1 节全部不变量：
 * 1. 限制在 `[bodyStart, doc.content.size]` 合法正文区间；
 * 2. 若非空范围切入 `ruby` 或 Slides 复合对象内部，较小端向前、较大端向后吸附并恢复原方向；
 * 3. 若起点与终点跨表格内外边界，将整表作为整体纳入范围（规范第 2.2 节）；
 * 4. 幂等：校正两次与校正一次结果完全相同。
 */
export function normalizeEndpoints(
  doc: ProseMirrorNode,
  rawAnchor: number,
  rawHead: number,
): { anchor: number; head: number } {
  const bodyStart = getBodyStartOffset(doc);
  const maxPos = doc.content.size;
  const clamp = (p: number) => Math.max(bodyStart, Math.min(p, maxPos));

  let anchor = clamp(rawAnchor);
  let head = clamp(rawHead);

  if (anchor === head) {
    const $p = doc.resolve(anchor);
    const rubyDepth = findEnclosingRubyDepth($p);
    if (rubyDepth > 0) {
      const start = $p.before(rubyDepth);
      const end = $p.after(rubyDepth);
      anchor = anchor - start <= end - anchor ? start : end;
      head = anchor;
    }
    return { anchor, head };
  }

  const forward = head >= anchor;
  let from = Math.min(anchor, head);
  let to = Math.max(anchor, head);

  // 1. 行内 ruby 吸附
  const $from = doc.resolve(from);
  const fromRuby = findEnclosingRubyDepth($from);
  if (fromRuby > 0) from = $from.before(fromRuby);

  const $to = doc.resolve(to);
  const toRuby = findEnclosingRubyDepth($to);
  if (toRuby > 0) to = $to.after(toRuby);

  // 2. Slides 复合对象吸附（禁止端点停在可见分页符 `---` 与其 `slideFrontmatter` 之间）
  const snapCompositeEdge = (pos: number, expandDir: -1 | 1): number => {
    const $p = doc.resolve(pos);
    if (
      $p.nodeBefore?.type.name === "horizontalRule" &&
      $p.nodeBefore.attrs.marker === "---" &&
      $p.nodeAfter?.type.name === "slideFrontmatter"
    ) {
      const hrPos = pos - $p.nodeBefore.nodeSize;
      if (hrPos >= bodyStart) {
        return expandDir < 0 ? hrPos : pos + $p.nodeAfter.nodeSize;
      }
    }
    return pos;
  };
  from = snapCompositeEdge(from, -1);
  to = snapCompositeEdge(to, 1);

  // 3. 表格边界吸附：跨表内外时整表作为一个单位纳入范围（规范第 2.2 节）
  const $f2 = doc.resolve(from);
  const $t2 = doc.resolve(to);
  const fromTable = findEnclosingTableDepth($f2);
  const toTable = findEnclosingTableDepth($t2);
  const sameTable =
    fromTable > 0 && toTable > 0 && $f2.before(fromTable) === $t2.before(toTable);
  if (!sameTable) {
    if (fromTable > 0) from = $f2.before(fromTable);
    if (toTable > 0) to = $t2.after(toTable);
  }

  from = clamp(from);
  to = clamp(to);
  return forward ? { anchor: from, head: to } : { anchor: to, head: from };
}

/**
 * 根据校正后的 `(anchor, head)` 构造最合适的 ProseMirror 选区：
 * - `preferFocus = true` 且恰好覆盖单个块级原子 → `NodeSelection`；
 * - 折叠态 → `TextSelection` 或最近合法位置；
 * - 两端均在 textblock 内 → 标准 `TextSelection`；
 * - 至少一端在块外缘 → `AtomicRangeSelection`（`visible = true`）。
 */
export function createNormalizedSelection(
  doc: ProseMirrorNode,
  rawAnchor: number,
  rawHead: number,
  opts?: { preferObjectFocus?: boolean },
): Selection {
  const { anchor, head } = normalizeEndpoints(doc, rawAnchor, rawHead);
  const $anchor = doc.resolve(anchor);
  const $head = doc.resolve(head);

  if (anchor === head) {
    if ($anchor.parent.isTextblock) return TextSelection.create(doc, anchor);
    return Selection.near($anchor, 1);
  }

  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  if (opts?.preferObjectFocus) {
    const unit = getBlockUnitAt(doc, from);
    if (unit && unit.from === from && unit.to === to && !unit.composite) {
      return NodeSelection.create(doc, from);
    }
  }

  if ($anchor.parent.isTextblock && $head.parent.isTextblock) {
    return TextSelection.create(doc, anchor, head);
  }

  return new AtomicRangeSelection($anchor, $head);
}

/**
 * 统一区间计算规则（规范第 3.3 节）：
 * 根据起点（文本点或对象 `[l, r)`）与目标（文本点或对象 `[p, q)`）计算覆盖两者的最小连续区间。
 */
export type RangeEndpointTarget =
  | { kind: "point"; pos: number }
  | { kind: "object"; from: number; to: number };

export function computeRangeFromOriginAndTarget(
  origin: SelectionOriginMeta,
  target: RangeEndpointTarget,
): { anchor: number; head: number; restoredObjectFocus: boolean } {
  if (origin.kind === "point") {
    const a = origin.range[0];
    if (target.kind === "point") {
      return { anchor: a, head: target.pos, restoredObjectFocus: false };
    }
    const { from: p, to: q } = target;
    if (a <= p) return { anchor: a, head: q, restoredObjectFocus: false };
    if (a >= q) return { anchor: a, head: p, restoredObjectFocus: false };
    // 起点在对象内（兜底）：按上次方向默认正向
    const dir = origin.direction ?? 1;
    return dir >= 0
      ? { anchor: p, head: q, restoredObjectFocus: false }
      : { anchor: q, head: p, restoredObjectFocus: false };
  }

  const [l, r] = origin.range;
  if (target.kind === "point") {
    if (target.pos > r) return { anchor: l, head: target.pos, restoredObjectFocus: false };
    if (target.pos < l) return { anchor: r, head: target.pos, restoredObjectFocus: false };
    const dir = origin.direction ?? 1;
    return {
      anchor: dir >= 0 ? l : r,
      head: dir >= 0 ? r : l,
      restoredObjectFocus: Boolean(origin.fromObjectFocus),
    };
  }

  const { from: p, to: q } = target;
  if (p >= l && q <= r) {
    const dir = origin.direction ?? 1;
    return {
      anchor: dir >= 0 ? l : r,
      head: dir >= 0 ? r : l,
      restoredObjectFocus: Boolean(origin.fromObjectFocus),
    };
  }
  if (q > r) return { anchor: l, head: q, restoredObjectFocus: false };
  return { anchor: r, head: p, restoredObjectFocus: false };
}

/**
 * 范围选区高亮装饰（规范第 7.2 节）：
 * - 仅给非空范围覆盖的原子节点挂 `.pm-range-selected`（单层底色，屏蔽内部原生 `::selection`）；
 * - 普通文字与链接全程交由浏览器原生 `::selection` 绘制，不加额外文字背景；
 * - 复合对象聚焦态给主分页符挂 `.ProseMirror-selectednode`。
 */
export function atomicRangeSelectionDecorations(state: {
  doc: ProseMirrorNode;
  selection: Selection;
  pluginState?: AtomicSelectionPluginState | null;
}): DecorationSet | null {
  const { doc, selection } = state;
  const pluginState = state.pluginState ?? null;
  if (selection.empty || selection instanceof NodeSelection) return null;

  const { from, to } = selection;
  const decos: Decoration[] = [];

  if (
    pluginState?.focusedCompositeRange &&
    pluginState.focusedCompositeRange[0] === from &&
    pluginState.focusedCompositeRange[1] === to
  ) {
    const unit = getBlockUnitAt(doc, from);
    if (unit && unit.composite) {
      decos.push(
        Decoration.node(unit.from, unit.from + unit.node.nodeSize, {
          class: "ProseMirror-selectednode",
        }),
      );
      return DecorationSet.create(doc, decos);
    }
  }

  const isBlurred = pluginState ? !pluginState.focused : false;

  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (RANGE_SELECTED_ATOM_TYPES.has(node.type.name)) {
      const nodeEnd = pos + node.nodeSize;
      if (pos >= from && nodeEnd <= to) {
        decos.push(Decoration.node(pos, nodeEnd, { class: "pm-range-selected" }));
      }
      return false;
    }
    if (node.type.name === "ruby") {
      return false;
    }
    if (isBlurred && node.isText && parent?.type.name !== "ruby") {
      const segFrom = Math.max(from, pos);
      const segTo = Math.min(to, pos + node.nodeSize);
      if (segTo > segFrom) {
        decos.push(Decoration.inline(segFrom, segTo, { class: "pm-inactive-text-selected" }));
      }
      return false;
    }
    return true;
  });

  return decos.length ? DecorationSet.create(doc, decos) : null;
}

/**
 * 兼容导出：检测非空 TextSelection 落在 ruby 内部时将其吸附到 ruby 外边界。
 */
export function snapSelectionAroundRuby(state: {
  doc: ProseMirrorNode;
  selection: Selection;
}): TextSelection | null {
  const { doc, selection } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { anchor, head } = normalizeEndpoints(doc, selection.anchor, selection.head);
  if (anchor === selection.anchor && head === selection.head) return null;
  return TextSelection.create(doc, anchor, head);
}
