import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface UseTreeMarqueeOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  disabled: boolean;
  selectedPathsRef: React.RefObject<Set<string>>;
  onSelectionChange: (next: Set<string>) => void;
  onSuppressNextClick: () => void;
  onInteract?: () => void;
}

type MarqueeMode = "replace" | "add" | "toggle";

interface MarqueeSession {
  startContentX: number;
  startContentY: number;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  mode: MarqueeMode;
  baseSelected: Set<string>;
  active: boolean;
}

const DRAG_THRESHOLD = 5;
const EDGE_ZONE = 28;
const MAX_SCROLL_STEP = 12;

/**
 * 文件树空白区 / Alt+拖动 框选多选状态机：
 * - 在容器内容坐标系（含 scrollTop/scrollLeft）内计算框选矩形，支持边缘自动滚动；
 * - 支持普通框选（替换）、Shift+框选（追加）、Ctrl/Cmd+框选（反选切换）；
 * - 框选结束后自动抑制尾随 click，防止空白区点击清掉刚框选的集合。
 */
export function useTreeMarquee({
  containerRef,
  disabled,
  selectedPathsRef,
  onSelectionChange,
  onSuppressNextClick,
  onInteract,
}: UseTreeMarqueeOptions) {
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const sessionRef = useRef<MarqueeSession | null>(null);
  const rafRef = useRef<number | null>(null);

  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onSuppressRef = useRef(onSuppressNextClick);
  onSuppressRef.current = onSuppressNextClick;
  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;

  const stopAutoScroll = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const session = sessionRef.current;
      const container = containerRef.current;
      if (!session || !session.active || !container) return;

      const rect = container.getBoundingClientRect();
      const curContentX = Math.max(
        0,
        Math.min(container.scrollWidth, clientX - rect.left + container.scrollLeft),
      );
      const curContentY = Math.max(
        0,
        Math.min(container.scrollHeight, clientY - rect.top + container.scrollTop),
      );

      const left = Math.min(session.startContentX, curContentX);
      const top = Math.min(session.startContentY, curContentY);
      const right = Math.max(session.startContentX, curContentX);
      const bottom = Math.max(session.startContentY, curContentY);
      const width = Math.max(1, right - left);
      const height = Math.max(1, bottom - top);

      setMarqueeBox({ left, top, width, height });

      // 命中检测：将每一行的视口矩形映射到容器内容坐标系并与选框求交
      const hits = new Set<string>();
      const rows = container.querySelectorAll<HTMLElement>("[data-tree-path]");
      for (const row of rows) {
        const path = row.dataset.treePath;
        if (!path) continue;
        const r = row.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const rowLeft = r.left - rect.left + container.scrollLeft;
        const rowRight = r.right - rect.left + container.scrollLeft;
        const rowTop = r.top - rect.top + container.scrollTop;
        const rowBottom = r.bottom - rect.top + container.scrollTop;
        if (rowBottom > top && rowTop < bottom && rowRight > left && rowLeft < right) {
          hits.add(path);
        }
      }

      let next: Set<string>;
      if (session.mode === "toggle") {
        next = new Set(session.baseSelected);
        for (const p of hits) {
          if (next.has(p)) next.delete(p);
          else next.add(p);
        }
      } else if (session.mode === "add") {
        next = new Set(session.baseSelected);
        for (const p of hits) next.add(p);
      } else {
        next = hits;
      }
      onSelectionChangeRef.current(next);
    },
    [containerRef],
  );

  const ensureAutoScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    const tick = () => {
      const session = sessionRef.current;
      const container = containerRef.current;
      if (!session || !session.active || !container) {
        rafRef.current = null;
        return;
      }
      const rect = container.getBoundingClientRect();
      let delta = 0;
      if (session.lastClientY < rect.top + EDGE_ZONE) {
        const ratio = Math.min(1, (rect.top + EDGE_ZONE - session.lastClientY) / EDGE_ZONE);
        delta = -Math.ceil(ratio * MAX_SCROLL_STEP);
      } else if (session.lastClientY > rect.bottom - EDGE_ZONE) {
        const ratio = Math.min(1, (session.lastClientY - (rect.bottom - EDGE_ZONE)) / EDGE_ZONE);
        delta = Math.ceil(ratio * MAX_SCROLL_STEP);
      }
      if (delta !== 0) {
        const before = container.scrollTop;
        container.scrollTop = Math.max(
          0,
          Math.min(container.scrollHeight - container.clientHeight, container.scrollTop + delta),
        );
        if (container.scrollTop !== before) {
          updateFromPointer(session.lastClientX, session.lastClientY);
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [containerRef, updateFromPointer]);

  const onContainerMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (disabled || e.button !== 0) return;
      const container = containerRef.current;
      if (!container) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea")) return;

      // 普通拖动仅从空白区域（底部留白、左右内边距沟槽、行间缝隙）触发；
      // 按住 Alt 时允许在文件树任意位置直接拉框多选。
      if (!e.altKey && target?.closest("[data-tree-path], [data-folded-toggle], button")) {
        return;
      }

      if (e.altKey) {
        e.preventDefault();
      }
      onInteractRef.current?.();
      const rect = container.getBoundingClientRect();
      const mode: MarqueeMode =
        e.ctrlKey || e.metaKey ? "toggle" : e.shiftKey ? "add" : "replace";

      sessionRef.current = {
        startContentX: Math.max(0, e.clientX - rect.left + container.scrollLeft),
        startContentY: Math.max(0, e.clientY - rect.top + container.scrollTop),
        startClientX: e.clientX,
        startClientY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        mode,
        baseSelected: new Set(selectedPathsRef.current),
        active: false,
      };
    },
    [containerRef, disabled, selectedPathsRef],
  );

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const session = sessionRef.current;
      if (!session) return;
      session.lastClientX = e.clientX;
      session.lastClientY = e.clientY;
      if (!session.active) {
        if (
          Math.hypot(e.clientX - session.startClientX, e.clientY - session.startClientY) <
          DRAG_THRESHOLD
        ) {
          return;
        }
        session.active = true;
        window.getSelection()?.removeAllRanges();
        ensureAutoScroll();
      }
      updateFromPointer(e.clientX, e.clientY);
    };

    const finish = () => {
      const session = sessionRef.current;
      if (!session) return;
      const wasActive = session.active;
      sessionRef.current = null;
      stopAutoScroll();
      setMarqueeBox(null);
      if (wasActive) {
        onSuppressRef.current();
        containerRef.current?.focus({ preventScroll: true });
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", finish);
    window.addEventListener("blur", finish);
    return () => {
      stopAutoScroll();
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("blur", finish);
    };
  }, [containerRef, ensureAutoScroll, stopAutoScroll, updateFromPointer]);

  return { marqueeBox, onContainerMouseDown };
}
