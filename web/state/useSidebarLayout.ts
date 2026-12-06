import { useCallback, useEffect, useRef, useState } from "react";
import { IS_DEMO } from "../api/notesApi";

const SIDE_KEY = IS_DEMO ? "tydora-demo-side-v2" : "tydora-side-v2";
export const SIDE_MIN_W = 190;
export const SIDE_MAX_W = 480;
const SIDE_COLLAPSE_W = 120;
const SIDE_DRAG_PX = 10;

interface SideConfig {
  lo: boolean;
  ro: boolean;
  lw: number;
  rw: number;
}

function loadSideConfig(): SideConfig {
  // 默认：左侧栏 ~240px 展开，右侧抽屉默认收起
  const def: SideConfig = { lo: true, ro: false, lw: 240, rw: 280 };
  try {
    const p = JSON.parse(localStorage.getItem(SIDE_KEY) || "{}");
    return {
      lo: typeof p.lo === "boolean" ? p.lo : def.lo,
      ro: typeof p.ro === "boolean" ? p.ro : def.ro,
      lw: Number.isFinite(p.lw) ? Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, p.lw)) : def.lw,
      rw: Number.isFinite(p.rw) ? Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, p.rw)) : def.rw,
    };
  } catch {
    return def;
  }
}

export interface PullState {
  side: "left" | "right";
  startX: number;
  startWidth: number;
  wasCollapsed: boolean;
}

/**
 * 三栏工作台布局状态：
 * - 左栏默认 ~240px 可拖拽调宽、`Cmd/Ctrl + \` 折叠/展开；
 * - 右侧抽屉默认收起，支持拖拽调宽与点击收放。
 */
export function useSidebarLayout() {
  const [initial] = useState(loadSideConfig);
  const [leftOpen, setLeftOpen] = useState(initial.lo);
  const [rightOpen, setRightOpen] = useState(initial.ro);
  const [leftWidth, setLeftWidth] = useState(initial.lw);
  const [rightWidth, setRightWidth] = useState(initial.rw);

  const [pulling, setPulling] = useState<PullState | null>(null);
  const [pullWidth, setPullWidth] = useState(0);
  const pullWidthRef = useRef(0);
  const pullMovedRef = useRef(false);
  const pullExpandedRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        SIDE_KEY,
        JSON.stringify({ lo: leftOpen, ro: rightOpen, lw: leftWidth, rw: rightWidth }),
      );
    } catch {
      /* ignore */
    }
  }, [leftOpen, rightOpen, leftWidth, rightWidth]);

  // 绑定 Cmd/Ctrl + \ 折叠/展开左侧边栏
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === "\\") {
        e.preventDefault();
        setLeftOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const startPull = useCallback(
    (side: "left" | "right") => (e: React.MouseEvent) => {
      e.preventDefault();
      const wasCollapsed = side === "left" ? !leftOpen : !rightOpen;
      const startWidth = wasCollapsed ? 0 : side === "left" ? leftWidth : rightWidth;
      pullMovedRef.current = false;
      pullExpandedRef.current = !wasCollapsed;
      pullWidthRef.current = startWidth;
      setPullWidth(startWidth);
      setPulling({ side, startX: e.clientX, startWidth, wasCollapsed });
    },
    [leftOpen, rightOpen, leftWidth, rightWidth],
  );

  useEffect(() => {
    if (!pulling) return;
    const onMove = (e: MouseEvent) => {
      const delta = e.clientX - pulling.startX;
      if (Math.abs(delta) >= SIDE_DRAG_PX) pullMovedRef.current = true;
      const outward = pulling.side === "left" ? delta : -delta;
      const live = Math.max(0, Math.min(SIDE_MAX_W, pulling.startWidth + outward));
      if (pulling.wasCollapsed && !pullExpandedRef.current && pullMovedRef.current) {
        pullExpandedRef.current = true;
        if (pulling.side === "left") setLeftOpen(true);
        else setRightOpen(true);
      }
      pullWidthRef.current = live;
      setPullWidth(live);
    };
    const onUp = () => {
      const live = pullWidthRef.current;
      const moved = pullMovedRef.current;
      const expanded = pullExpandedRef.current;
      const { side, wasCollapsed } = pulling;
      setPulling(null);
      if (!moved) {
        if (wasCollapsed) {
          if (side === "left") setLeftOpen(true);
          else setRightOpen(true);
        } else if (side === "left") {
          setLeftOpen(false);
        } else {
          setRightOpen(false);
        }
        return;
      }
      if (!expanded) return;
      if (live < SIDE_COLLAPSE_W) {
        if (side === "left") setLeftOpen(false);
        else setRightOpen(false);
      } else {
        const w = Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, live));
        if (side === "left") setLeftWidth(w);
        else setRightWidth(w);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [pulling]);

  const toggleLeft = useCallback(() => setLeftOpen((p) => !p), []);
  const toggleRight = useCallback(() => setRightOpen((p) => !p), []);

  return {
    leftOpen,
    rightOpen,
    setLeftOpen,
    setRightOpen,
    toggleLeft,
    toggleRight,
    leftWidth,
    rightWidth,
    pulling,
    pullWidth,
    startPull,
  };
}
