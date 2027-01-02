import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  findInlineObjectAtElement,
  hitResultToDragTarget,
  hitTestEditorPoint,
  isIndependentControlTarget,
  type PointerHitResult,
} from "./geometry";
import {
  AtomicRangeSelection,
  atomicSelectionPluginKey,
  computeRangeFromOriginAndTarget,
  createNormalizedSelection,
  findEnclosingTableDepth,
  getBlockUnitAt,
  getBodyStartOffset,
  SET_SELECTION_ORIGIN_META,
  type SelectionOriginMeta,
} from "./model";
import {
  DragOverlayController,
  executeDragDropTransaction,
  isCopyModifierPressed,
  isMacPlatform,
  isPointInsideSelection,
  resolveDragSourceAtPoint,
  resolveDropTarget,
  type DragSource,
  type DropTarget,
} from "./drag";

const suppressedClickUntil = new WeakMap<EditorView, number>();

/** 标记本次手势（拖选 / Shift 点击 / 取消）派生的 click 须被对象点击处理器忽略 */
export function suppressNextSelectionClick(view: EditorView): void {
  suppressedClickUntil.set(view, Date.now() + 250);
}

/** 供 math / ruby / link / toc / wikiLink 在 click 中查询本次点击是否应被手势系统吞掉 */
export function isSelectionClickSuppressed(view: EditorView): boolean {
  const until = suppressedClickUntil.get(view);
  if (!until) return false;
  if (Date.now() > until) {
    suppressedClickUntil.delete(view);
    return false;
  }
  return true;
}

/**
 * 计算选区 `[from, to]` 内实际包含文本字符的最小外接文本区间 `[firstTextPos, lastTextPos]`。
 * 两端保证落在合法 textblock 内，避免 Chromium 把落在两个 `contenteditable="false"` 原子块
 * 之间的 DOM Range 自动推到下方段落/链接上造成选区断层。
 */
function findCoveredTextSpan(view: EditorView, from: number, to: number): [number, number] | null {
  const doc = view.state.doc;
  let first: number | null = null;
  let last: number | null = null;
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const segFrom = Math.max(from, pos + 1);
    const segTo = Math.min(to, pos + node.nodeSize - 1);
    if (segTo > segFrom) {
      if (first === null) first = segFrom;
      last = segTo;
    }
    return false;
  });
  return first !== null && last !== null && last > first ? [first, last] : null;
}

/**
 * 显式同步浏览器 DOM Selection 与 `view.state.selection`（规范第 7.1 节）：
 * - 普通文本选区：精确同步 `[anchor, head]`；
 * - AtomicRangeSelection（至少一端停在块级原子边界）：将 DOM Range 投影到 `[from, to]` 内
 *   实际覆盖的合法文本区间（无文本时折叠），既保持普通文字 100% 原生 `::selection` 高度，
 *   又杜绝 Chromium 把非可编辑块边界推到下方链接/段落上产生视觉断层。
 */
export function syncDomSelectionToState(view: EditorView): void {
  if (typeof window === "undefined" || view.isDestroyed) return;
  const domSel = window.getSelection();
  if (!domSel) return;

  const sel = view.state.selection;
  if (sel instanceof NodeSelection) {
    if (!domSel.isCollapsed) domSel.removeAllRanges();
    return;
  }

  let domAnchorPos = sel.anchor;
  let domHeadPos = sel.head;
  if (sel instanceof AtomicRangeSelection) {
    const span = findCoveredTextSpan(view, sel.from, sel.to);
    if (!span) {
      const observer = (view as any).domObserver;
      observer?.disconnectSelection?.();
      try {
        if (!domSel.isCollapsed) domSel.removeAllRanges();
      } finally {
        observer?.setCurSelection?.();
        observer?.connectSelection?.();
      }
      return;
    }
    const forward = sel.anchor <= sel.head;
    domAnchorPos = forward ? span[0] : span[1];
    domHeadPos = forward ? span[1] : span[0];
  }

  try {
    const anchorDom = view.domAtPos(domAnchorPos);
    const headDom = view.domAtPos(domHeadPos);
    if (!anchorDom?.node || !headDom?.node) return;

    const alreadySynced =
      domSel.anchorNode === anchorDom.node &&
      domSel.anchorOffset === anchorDom.offset &&
      domSel.focusNode === headDom.node &&
      domSel.focusOffset === headDom.offset;
    if (alreadySynced) return;

    const observer = (view as any).domObserver;
    observer?.disconnectSelection?.();
    try {
      domSel.setBaseAndExtent(anchorDom.node, anchorDom.offset, headDom.node, headDom.offset);
    } catch {
      const range = document.createRange();
      const forward = domAnchorPos <= domHeadPos;
      const start = forward ? anchorDom : headDom;
      const end = forward ? headDom : anchorDom;
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      domSel.removeAllRanges();
      domSel.addRange(range);
    } finally {
      observer?.setCurSelection?.();
      observer?.connectSelection?.();
    }
  } catch {
    // 布局未就绪或节点已卸载时忽略
  }
}

function getSelectionOriginFromState(view: EditorView): SelectionOriginMeta {
  const pluginState = atomicSelectionPluginKey.getState(view.state);
  if (pluginState?.origin) return pluginState.origin;

  const sel = view.state.selection;
  if (sel instanceof NodeSelection) {
    const unit = getBlockUnitAt(view.state.doc, sel.from);
    if (unit) {
      return { kind: "object", range: [unit.from, unit.to], fromObjectFocus: true, direction: 1 };
    }
    return { kind: "object", range: [sel.from, sel.to], fromObjectFocus: true, direction: 1 };
  }
  if (pluginState?.focusedCompositeRange) {
    return {
      kind: "object",
      range: pluginState.focusedCompositeRange,
      fromObjectFocus: true,
      direction: 1,
    };
  }
  return { kind: "point", range: [sel.anchor, sel.anchor] };
}

function resolveClickAtPoint(
  view: EditorView,
  hit: PointerHitResult,
  clientY: number,
): { selection: Selection; origin: SelectionOriginMeta; compositeFocus: [number, number] | null } {
  const doc = view.state.doc;
  const bodyStart = getBodyStartOffset(doc);

  if (hit.kind === "object") {
    const unit = !hit.inline ? getBlockUnitAt(doc, hit.from) : null;
    if (unit) {
      if (unit.composite) {
        return {
          selection: createNormalizedSelection(doc, unit.from, unit.to),
          origin: { kind: "object", range: [unit.from, unit.to], fromObjectFocus: true, direction: 1 },
          compositeFocus: [unit.from, unit.to],
        };
      }
      return {
        selection: NodeSelection.create(doc, unit.from),
        origin: { kind: "object", range: [unit.from, unit.to], fromObjectFocus: true, direction: 1 },
        compositeFocus: null,
      };
    }
    // 行内对象（ruby / inlineMath / image / wikiLink）：由对象自身 click 处理；若未消费则聚焦
    const node = doc.nodeAt(hit.from);
    if (node && NodeSelection.isSelectable(node) && node.type.name !== "ruby") {
      return {
        selection: NodeSelection.create(doc, hit.from),
        origin: { kind: "object", range: [hit.from, hit.to], fromObjectFocus: true, direction: 1 },
        compositeFocus: null,
      };
    }
    return {
      selection: createNormalizedSelection(doc, hit.from, hit.to),
      origin: { kind: "object", range: [hit.from, hit.to], fromObjectFocus: false, direction: 1 },
      compositeFocus: null,
    };
  }

  if (hit.kind === "point") {
    const pos = Math.max(bodyStart, Math.min(hit.pos, doc.content.size));
    return {
      selection: createNormalizedSelection(doc, pos, pos),
      origin: { kind: "point", range: [pos, pos] },
      compositeFocus: null,
    };
  }

  // 规范第 4.2.2 节：普通单击空白按 (上块.bottom + 下块.top) / 2 找较近一侧，等距取下块
  const { prev, next } = hit;
  let chosen = next ?? prev;
  if (prev && next) {
    const midY = (prev.bottom + next.top) / 2;
    chosen = clientY < midY ? prev : next;
  }
  if (!chosen) {
    return {
      selection: createNormalizedSelection(doc, bodyStart, bodyStart),
      origin: { kind: "point", range: [bodyStart, bodyStart] },
      compositeFocus: null,
    };
  }
  if (chosen.kind === "atom") {
    const unit = getBlockUnitAt(doc, chosen.from);
    if (unit?.composite) {
      return {
        selection: createNormalizedSelection(doc, unit.from, unit.to),
        origin: { kind: "object", range: [unit.from, unit.to], fromObjectFocus: true, direction: 1 },
        compositeFocus: [unit.from, unit.to],
      };
    }
    return {
      selection: NodeSelection.create(doc, chosen.from),
      origin: { kind: "object", range: [chosen.from, chosen.to], fromObjectFocus: true, direction: 1 },
      compositeFocus: null,
    };
  }
  const edgePos = chosen === prev ? chosen.to - 1 : chosen.from + 1;
  return {
    selection: createNormalizedSelection(doc, edgePos, edgePos),
    origin: { kind: "point", range: [edgePos, edgePos] },
    compositeFocus: null,
  };
}

/**
 * 创建统一主键指针手势处理器（规范第 4.1 & 7.1 节）：
 * - 按下即确定归属（单次主键按下统一接管，双击/三击在普通文字上保留原生分词选段，表格单元格内拖选交由表格插件）；
 * - 4 CSS px 阈值严格区分单击与拖选；
 * - 拖选全程单一真相源，每次更新同步 state.selection 与 DOM Selection；
 * - 支持滚边自动滚动、Esc 取消恢复按下前选区、吞掉拖选/Shift 派生点击。
 */
export function createPointerSelectionHandler() {
  interface GestureSession {
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    shiftKey: boolean;
    dragging: boolean;
    /** 超过 4px 阈值后锁定的手势模式，本次手势内不再切换 */
    gestureMode: "undecided" | "range-select" | "content-drag";
    /** 潜在内容拖拽源（选区内按下或独立块级原子对象直接按下） */
    potentialDrag: DragSource | null;
    /** 当前是否处于复制态（Windows/Linux: Ctrl，Mac: Option），支持拖动中实时切换 */
    copyMode: boolean;
    lastDropTarget: DropTarget | null;
    startedInTable: boolean;
    prevSelection: Selection;
    origin: SelectionOriginMeta;
    startHit: PointerHitResult;
    scrollRaf: number | null;
  }

  let session: GestureSession | null = null;
  let activeCleanup: (() => void) | null = null;
  const dragOverlay = new DragOverlayController();
  const TOUCH_SUPPRESS_WINDOW_MS = 1000;
  let lastTouchAt = 0;
  let lastPointerType = "";

  const isTouchInputActive = (event?: Event): boolean => {
    if (
      event &&
      typeof (event as { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities
        ?.firesTouchEvents === "boolean" &&
      (event as { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities!
        .firesTouchEvents
    ) {
      return true;
    }
    if (lastPointerType === "touch" || lastPointerType === "pen") {
      return true;
    }
    return lastTouchAt > 0 && Date.now() - lastTouchAt < TOUCH_SUPPRESS_WINDOW_MS;
  };

  const stopSession = () => {
    if (session?.scrollRaf != null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(session.scrollRaf);
      session.scrollRaf = null;
    }
    dragOverlay.destroy();
    activeCleanup?.();
    activeCleanup = null;
    session = null;
  };

  return {
    destroy: stopSession,

    handlePointerDown(event: Event): void {
      const pe = event as PointerEvent;
      const pointerType = typeof pe.pointerType === "string" ? pe.pointerType : "";
      if (!pointerType) return;
      lastPointerType = pointerType;
      if (pointerType === "touch" || pointerType === "pen") {
        lastTouchAt = Date.now();
        stopSession();
      } else if (pointerType === "mouse") {
        lastTouchAt = 0;
      }
    },

    handleTouchActivity(): void {
      lastTouchAt = Date.now();
      lastPointerType = "touch";
      stopSession();
    },

    isTouchActive(): boolean {
      return isTouchInputActive();
    },

    handleMouseMoveHover(view: EditorView, event: Event): boolean {
      if (session || view.isDestroyed || isTouchInputActive(event)) return false;
      const me = event as MouseEvent;
      if (!view.editable || view.state.selection.empty || view.state.selection.constructor?.name === "CellSelection") {
        view.dom.classList.remove("pm-hover-selection");
        return false;
      }
      const inTableCell = me.target instanceof Element && Boolean(me.target.closest("td, th"));
      if (inTableCell) {
        view.dom.classList.remove("pm-hover-selection");
        return false;
      }
      const hit = hitTestEditorPoint(view, me.clientX, me.clientY, { tableAsObject: true });
      const inside = isPointInsideSelection(view, hit, me.clientX, me.clientY);
      view.dom.classList.toggle("pm-hover-selection", inside);
      return false;
    },

    handleMouseLeave(view: EditorView): boolean {
      view.dom.classList.remove("pm-hover-selection");
      return false;
    },

    handleMouseDown(view: EditorView, event: Event): boolean {
      // 触摸 / 触控笔交由系统原生处理（iPadOS 软键盘唤起、长按选词、水滴选区手柄）；
      // 绝不在兼容 mousedown 上 preventDefault()，外接鼠标 / 触控板仍走完整桌面选区手势。
      if (isTouchInputActive(event)) {
        stopSession();
        view.dom.classList.remove("pm-hover-selection");
        return false;
      }
      const me = event as MouseEvent;
      if (me.button !== 0 || me.metaKey) return false;
      const mac = isMacPlatform();
      const hasDisallowedModifier = mac ? me.ctrlKey : me.altKey;
      if (hasDisallowedModifier) return false;
      const copyModifierOnDown = isCopyModifierPressed(me);
      if (isIndependentControlTarget(me.target)) return false;

      // 输入法组字期间不干扰（规范第 6.2 节）
      if ((view as any).composing) return false;

      // 检查是否落在表格单元格内（规范第 2.2 节：同表跨格交由表格 CellSelection）
      const inTableCell = me.target instanceof Element && Boolean(me.target.closest("td, th"));
      if (inTableCell && !me.shiftKey) {
        return false;
      }

      // 双击/三击普通文字：交给浏览器原生分词/选段；若落在块级原子上则阻止选中公式内部排版文字
      const startHit = hitTestEditorPoint(view, me.clientX, me.clientY, {
        tableAsObject: !inTableCell,
      });
      if (!startHit) return false;

      if (me.detail >= 2) {
        if (copyModifierOnDown) return false;
        if (startHit.kind === "object" && !startHit.inline) {
          me.preventDefault();
          return true;
        }
        return false;
      }

      // 判定是否为潜在内容拖拽源（选区内按下，或直接按住独立块级原子对象）
      const potentialDrag = !me.shiftKey
        ? resolveDragSourceAtPoint(view, startHit, me.clientX, me.clientY)
        : null;

      // 按住 Ctrl/Option 时仅当起点可拖动内容才接管（选区外放行给 Ctrl+Click 跳转链接等默认行为）
      if (copyModifierOnDown && !potentialDrag) {
        return false;
      }

      stopSession();
      view.dom.classList.remove("pm-hover-selection");

      // 阻止浏览器启动并行原生拖选（规范第 7.1 节：同一手势只允许一个控制方；不阻止 click 派发）
      me.preventDefault();
      const wasFocused = view.hasFocus();
      const prevSelection = view.state.selection;
      let origin: SelectionOriginMeta;
      if (me.shiftKey) {
        origin = getSelectionOriginFromState(view);
      } else if (startHit.kind === "object") {
        origin = {
          kind: "object",
          range: [startHit.from, startHit.to],
          fromObjectFocus: false,
          direction: 1,
        };
      } else if (startHit.kind === "point") {
        origin = { kind: "point", range: [startHit.pos, startHit.pos] };
      } else {
        // 从空白起拖：以缝隙为点起步，不预选任一侧对象（规范第 4.2.2 节）
        const gapPos =
          startHit.prev?.kind === "textblock" && startHit.next?.kind === "textblock"
            ? me.clientY < (startHit.prev.bottom + startHit.next.top) / 2
              ? startHit.prev.to - 1
              : startHit.next.from + 1
            : startHit.pos;
        origin = { kind: "point", range: [gapPos, gapPos] };
      }

      // 失焦后普通点击编辑区：
      // - 落在淡色旧选区外部：先在 focus 前折叠旧选区，避免旧选区闪一下再消失；
      // - 落在淡色旧选区内部：保留旧选区供后续拖拽移动（若未拖动则松手时按单击落新光标）。
      const clickPos = origin.range[0];
      const clickedInsidePrevSelection =
        !prevSelection.empty && clickPos >= prevSelection.from && clickPos <= prevSelection.to;
      if (!wasFocused && !me.shiftKey && !prevSelection.empty && !clickedInsidePrevSelection) {
        const tr = view.state.tr
          .setSelection(createNormalizedSelection(view.state.doc, clickPos, clickPos))
          .setMeta("addToHistory", false)
          .setMeta(SET_SELECTION_ORIGIN_META, { origin: null, focusedCompositeRange: null });
        view.dispatch(tr);
        syncDomSelectionToState(view);
      }

      if (!wasFocused) {
        view.focus();
      }

      const curSession: GestureSession = {
        startX: me.clientX,
        startY: me.clientY,
        lastX: me.clientX,
        lastY: me.clientY,
        shiftKey: me.shiftKey,
        dragging: false,
        gestureMode: me.shiftKey ? "range-select" : "undecided",
        potentialDrag,
        copyMode: copyModifierOnDown,
        lastDropTarget: null,
        startedInTable: inTableCell,
        prevSelection,
        origin,
        startHit,
        scrollRaf: null,
      };
      session = curSession;

      const applyPoint = (clientX: number, clientY: number) => {
        if (view.isDestroyed) return;
        const hit = hitTestEditorPoint(view, clientX, clientY, {
          tableAsObject: !curSession.startedInTable,
        });
        if (!hit) return;

        // 起点在表内且当前移出表格：整表纳入范围（规范第 2.2 节）
        let effectiveOrigin = curSession.origin;
        if (curSession.startedInTable) {
          const $origin = view.state.doc.resolve(curSession.origin.range[0]);
          const tableDepth = findEnclosingTableDepth($origin);
          if (tableDepth > 0) {
            const tFrom = $origin.before(tableDepth);
            const tTo = $origin.after(tableDepth);
            const targetPos = hit.kind === "object" ? hit.from : hit.pos;
            if (targetPos < tFrom || targetPos > tTo) {
              effectiveOrigin = { kind: "object", range: [tFrom, tTo], direction: 1 };
            }
          }
        }

        const dragTarget = hitResultToDragTarget(hit, effectiveOrigin.range);
        const computed = computeRangeFromOriginAndTarget(effectiveOrigin, dragTarget);
        const nextSel = createNormalizedSelection(view.state.doc, computed.anchor, computed.head, {
          preferObjectFocus: computed.restoredObjectFocus,
        });

        const nextDirection: 1 | -1 =
          computed.head > computed.anchor
            ? 1
            : computed.head < computed.anchor
              ? -1
              : effectiveOrigin.direction ?? 1;
        curSession.origin = { ...effectiveOrigin, direction: nextDirection };

        const compositeFocus: [number, number] | null =
          computed.restoredObjectFocus &&
          nextSel instanceof AtomicRangeSelection &&
          nextSel.from === effectiveOrigin.range[0] &&
          nextSel.to === effectiveOrigin.range[1]
            ? [nextSel.from, nextSel.to]
            : null;

        if (!nextSel.eq(view.state.selection)) {
          const tr = view.state.tr
            .setSelection(nextSel)
            .setMeta("addToHistory", false)
            .setMeta(SET_SELECTION_ORIGIN_META, {
              origin: curSession.origin,
              focusedCompositeRange: compositeFocus,
            });
          view.dispatch(tr);
        }
        syncDomSelectionToState(view);
      };

      const updateContentDrag = (clientX: number, clientY: number) => {
        if (view.isDestroyed || !curSession.potentialDrag) return;
        const target = resolveDropTarget(
          view,
          clientX,
          clientY,
          curSession.potentialDrag,
          curSession.copyMode,
        );
        curSession.lastDropTarget = target;
        dragOverlay.update(clientX, clientY, curSession.copyMode, target);
      };

      // Shift 按下立即执行一次扩选（规范第 4.1 节）
      if (me.shiftKey) {
        suppressNextSelectionClick(view);
        applyPoint(me.clientX, me.clientY);
      }

      const scrollContainer = view.dom.closest(".tiptap-editor") as HTMLElement | null;

      const tickAutoScroll = () => {
        if (!session || session !== curSession || !curSession.dragging || !scrollContainer) {
          curSession.scrollRaf = null;
          return;
        }
        const rect = scrollContainer.getBoundingClientRect();
        const edge = 36;
        let delta = 0;
        if (curSession.lastY < rect.top + edge) {
          delta = -Math.max(4, Math.min(24, (rect.top + edge - curSession.lastY) * 0.65));
        } else if (curSession.lastY > rect.bottom - edge) {
          delta = Math.max(4, Math.min(24, (curSession.lastY - (rect.bottom - edge)) * 0.65));
        }
        if (delta !== 0) {
          const beforeTop = scrollContainer.scrollTop;
          scrollContainer.scrollTop += delta;
          if (scrollContainer.scrollTop !== beforeTop) {
            if (curSession.gestureMode === "content-drag") {
              updateContentDrag(curSession.lastX, curSession.lastY);
            } else {
              applyPoint(curSession.lastX, curSession.lastY);
            }
          }
          curSession.scrollRaf = requestAnimationFrame(tickAutoScroll);
        } else {
          curSession.scrollRaf = null;
        }
      };

      const onMouseMove = (moveEvent: MouseEvent) => {
        if (!session || session !== curSession) return;
        if ((moveEvent.buttons & 1) === 0) {
          onMouseUp(moveEvent);
          return;
        }
        curSession.lastX = moveEvent.clientX;
        curSession.lastY = moveEvent.clientY;
        const dx = moveEvent.clientX - curSession.startX;
        const dy = moveEvent.clientY - curSession.startY;
        if (!curSession.dragging && dx * dx + dy * dy < 16) return;

        if (!curSession.dragging) {
          curSession.dragging = true;
          suppressNextSelectionClick(view);
          if (curSession.gestureMode === "undecided") {
            curSession.gestureMode = curSession.potentialDrag ? "content-drag" : "range-select";
          }
          if (curSession.gestureMode === "content-drag" && curSession.potentialDrag) {
            curSession.copyMode = isCopyModifierPressed(moveEvent);
            // 若直接拖动尚未选中的独立块级对象，先视觉选中它以提示拖拽源
            if (curSession.potentialDrag.directBlockAtom) {
              const unit = getBlockUnitAt(view.state.doc, curSession.potentialDrag.from);
              if (unit) {
                const focusSel = unit.composite
                  ? createNormalizedSelection(view.state.doc, unit.from, unit.to, { preferObjectFocus: true })
                  : NodeSelection.create(view.state.doc, unit.from);
                view.dispatch(
                  view.state.tr
                    .setSelection(focusSel)
                    .setMeta("addToHistory", false)
                    .setMeta(SET_SELECTION_ORIGIN_META, {
                      origin: { kind: "object", range: [unit.from, unit.to], fromObjectFocus: true, direction: 1 },
                      focusedCompositeRange: unit.composite ? [unit.from, unit.to] : null,
                    }),
                );
              }
            }
            dragOverlay.start(
              curSession.potentialDrag.previewText,
              moveEvent.clientX,
              moveEvent.clientY,
              curSession.copyMode,
            );
          }
        }

        moveEvent.preventDefault();
        if (curSession.gestureMode === "content-drag") {
          curSession.copyMode = isCopyModifierPressed(moveEvent);
          updateContentDrag(moveEvent.clientX, moveEvent.clientY);
        } else {
          applyPoint(moveEvent.clientX, moveEvent.clientY);
        }

        if (scrollContainer && curSession.scrollRaf === null && typeof requestAnimationFrame !== "undefined") {
          const rect = scrollContainer.getBoundingClientRect();
          if (moveEvent.clientY < rect.top + 36 || moveEvent.clientY > rect.bottom - 36) {
            curSession.scrollRaf = requestAnimationFrame(tickAutoScroll);
          }
        }
      };

      const onMouseUp = (upEvent: MouseEvent) => {
        if (!session || session !== curSession) return;
        const wasDragging = curSession.dragging;
        const wasShift = curSession.shiftKey;
        const gestureMode = curSession.gestureMode;
        const dragSource = curSession.potentialDrag;
        const finalCopyMode = isCopyModifierPressed(upEvent);
        const upX = upEvent.clientX;
        const upY = upEvent.clientY;
        const prev = curSession.prevSelection;
        stopSession();

        if (view.isDestroyed) return;

        if (wasDragging && gestureMode === "content-drag" && dragSource) {
          suppressNextSelectionClick(view);
          const finalTarget = resolveDropTarget(view, upX, upY, dragSource, finalCopyMode);
          if (finalTarget.valid) {
            const applied = executeDragDropTransaction(view, dragSource, finalTarget.pos, finalCopyMode);
            if (applied) {
              syncDomSelectionToState(view);
            }
          } else if (dragSource.directBlockAtom) {
            // 取消直接拖拽未选中对象时，恢复按下前的原选区
            try {
              view.dispatch(
                view.state.tr
                  .setSelection(prev.map(view.state.doc, view.state.tr.mapping))
                  .setMeta("addToHistory", false),
              );
              syncDomSelectionToState(view);
            } catch {
              // 忽略映射失败
            }
          }
          return;
        }

        if (wasDragging || wasShift) {
          // 规范第 4.1 节：计入松手位置，并吞掉本次拖选或 Shift 派生的点击
          suppressNextSelectionClick(view);
          applyPoint(upX, upY);
          return;
        }

        // 未越过 4px 阈值 → 判定为单击
        const endHit = hitTestEditorPoint(view, upX, upY, {
          tableAsObject: !curSession.startedInTable,
        });
        if (!endHit) return;

        // 规范第 4.1 节：跨目标但不足阈值时按松手位置定位或聚焦，不激活对象点击
        const sameTarget =
          endHit.kind === curSession.startHit.kind &&
          (endHit.kind !== "object" ||
            (curSession.startHit.kind === "object" && endHit.from === curSession.startHit.from));
        if (!sameTarget) {
          suppressNextSelectionClick(view);
        }

        // 若单击的是可点击打开编辑框的对象（公式块/行内公式/ruby），留给其 click 处理器；
        // 但仍同步清理旧的范围选区，避免残留高亮
        const clickedEditableObject =
          sameTarget &&
          endHit.kind === "object" &&
          (endHit.dom?.classList.contains("tiptap-mathematics-render") ||
            endHit.dom?.classList.contains("md-ruby") ||
            endHit.dom?.classList.contains("wiki-link"));

        if (!clickedEditableObject) {
          const resolved = resolveClickAtPoint(view, endHit, upY);
          const tr = view.state.tr
            .setSelection(resolved.selection)
            .setMeta("addToHistory", false)
            .setMeta(SET_SELECTION_ORIGIN_META, {
              origin: resolved.origin,
              focusedCompositeRange: resolved.compositeFocus,
            });
          view.dispatch(tr);
          syncDomSelectionToState(view);
        } else {
          // 清除可能存在的旧范围选区，确保对象 click 处理器能正常触发
          const sel = view.state.selection;
          if (!sel.empty && !(sel instanceof NodeSelection)) {
            const tr = view.state.tr
              .setSelection(createNormalizedSelection(view.state.doc, endHit.from, endHit.from))
              .setMeta("addToHistory", false);
            view.dispatch(tr);
            syncDomSelectionToState(view);
          }
        }
      };

      const onKeyDown = (ke: KeyboardEvent) => {
        if (!session || session !== curSession || !curSession.dragging) return;
        if (ke.key === "Escape") {
          ke.preventDefault();
          ke.stopPropagation();
          const prev = curSession.prevSelection;
          stopSession();
          suppressNextSelectionClick(view);
          if (!view.isDestroyed) {
            try {
              const tr = view.state.tr
                .setSelection(prev.map(view.state.doc, view.state.tr.mapping))
                .setMeta("addToHistory", false);
              view.dispatch(tr);
              syncDomSelectionToState(view);
            } catch {
              // 忽略映射失败
            }
          }
          return;
        }
        // 内容拖拽过程中实时切换移动 / 复制（Ctrl 或 Mac Option）
        if (curSession.gestureMode === "content-drag") {
          const nextCopy = isCopyModifierPressed(ke);
          if (nextCopy !== curSession.copyMode) {
            curSession.copyMode = nextCopy;
            updateContentDrag(curSession.lastX, curSession.lastY);
          }
        }
      };

      const onKeyUp = (ke: KeyboardEvent) => {
        if (!session || session !== curSession || !curSession.dragging) return;
        if (curSession.gestureMode !== "content-drag") return;
        const nextCopy = isCopyModifierPressed(ke);
        if (nextCopy !== curSession.copyMode) {
          curSession.copyMode = nextCopy;
          updateContentDrag(curSession.lastX, curSession.lastY);
        }
      };

      const onCancel = () => {
        if (!session || session !== curSession) return;
        const prev = curSession.prevSelection;
        const shouldRestore = curSession.dragging && curSession.gestureMode === "content-drag" && curSession.potentialDrag?.directBlockAtom;
        stopSession();
        suppressNextSelectionClick(view);
        if (shouldRestore && !view.isDestroyed) {
          try {
            view.dispatch(
              view.state.tr
                .setSelection(prev.map(view.state.doc, view.state.tr.mapping))
                .setMeta("addToHistory", false),
            );
            syncDomSelectionToState(view);
          } catch {
            // 忽略映射失败
          }
        }
      };

      if (typeof window !== "undefined") {
        window.addEventListener("mousemove", onMouseMove, true);
        window.addEventListener("mouseup", onMouseUp, true);
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", onCancel, true);
        activeCleanup = () => {
          window.removeEventListener("mousemove", onMouseMove, true);
          window.removeEventListener("mouseup", onMouseUp, true);
          window.removeEventListener("keydown", onKeyDown, true);
          window.removeEventListener("keyup", onKeyUp, true);
          window.removeEventListener("blur", onCancel, true);
        };
      }

      return true;
    },

    handleMouseUpFallback(view: EditorView): void {
      if (session || isTouchInputActive()) return;
      if (typeof window === "undefined") return;
      const domSel = window.getSelection();
      if (!domSel || domSel.rangeCount === 0 || domSel.isCollapsed) return;
      const focusObj = findInlineObjectAtElement(view, domSel.focusNode);
      const anchorObj = findInlineObjectAtElement(view, domSel.anchorNode);
      if (!focusObj && !anchorObj) return;

      const sel = view.state.selection;
      let anchor = sel.anchor;
      let head = sel.head;
      const forward =
        focusObj && anchorObj
          ? focusObj.from >= anchorObj.from
          : focusObj
            ? focusObj.from >= anchor
            : head >= anchorObj!.from;
      if (anchorObj) anchor = forward ? anchorObj.from : anchorObj.to;
      if (focusObj) head = forward ? focusObj.to : focusObj.from;
      const nextSel = createNormalizedSelection(view.state.doc, anchor, head);
      if (!nextSel.eq(sel)) {
        view.dispatch(view.state.tr.setSelection(nextSel).setMeta("addToHistory", false));
        syncDomSelectionToState(view);
      }
    },
  };
}
