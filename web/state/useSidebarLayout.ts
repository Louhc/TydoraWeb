import { useCallback, useEffect, useRef, useState } from "react";
import { IS_DEMO } from "../api/notesApi";

const SIDE_KEY = IS_DEMO ? "tydora-demo-side-v2" : "tydora-side-v2";
const RIGHT_TAB_KEY = `${SIDE_KEY}-tab`;
export const RIGHT_DRAWER_TABS = ["search", "toc", "meta"] as const;
export type RightDrawerTab = typeof RIGHT_DRAWER_TABS[number];

function loadRightTab(): RightDrawerTab {
  try {
    const stored = localStorage.getItem(RIGHT_TAB_KEY);
    return RIGHT_DRAWER_TABS.find(tab => tab === stored) ?? "toc";
  } catch {
    return "toc";
  }
}

export const SIDE_MIN_W = 190;
export const SIDE_MAX_W = 480;
const SIDE_COLLAPSE_W = 120;
const SIDE_DRAG_PX = 10;
const MOBILE_BREAKPOINT = 900;

function checkIsMobile(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth < MOBILE_BREAKPOINT;
}

interface SideConfig {
  lo: boolean;
  ro: boolean;
  lw: number;
  rw: number;
}

function loadSideConfig(): SideConfig {
  // 默认：桌面左侧栏 ~240px 展开，右侧抽屉默认收起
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
 * - 桌面端：左栏默认 ~240px 可拖拽调宽、`Cmd/Ctrl + \` 折叠/展开；右抽屉默认收起，支持拖拽调宽；
 * - 移动端与平板（< 900px）：两侧抽屉默认收起、互不共存、以浮层滑出，避免挤压正文编辑区，且不覆盖桌面端持久化布局。
 */
export function useSidebarLayout() {
  const [isMobile, setIsMobile] = useState<boolean>(checkIsMobile);
  const [initial] = useState(loadSideConfig);
  const [leftOpen, setLeftOpenRaw] = useState(() => (checkIsMobile() ? false : initial.lo));
  const [rightOpen, setRightOpenRaw] = useState(() => (checkIsMobile() ? false : initial.ro));
  // 栏目偏好也适用于移动端，与桌面的展开状态和宽度分开保存。
  const [rightTab, setRightTabRaw] = useState(loadRightTab);
  const setRightTab = useCallback((tab: RightDrawerTab) => {
    setRightTabRaw(tab);
    try {
      localStorage.setItem(RIGHT_TAB_KEY, tab);
    } catch {
      // 存储不可用时仍允许切换栏目。
    }
  }, []);
  const [leftWidth, setLeftWidth] = useState(initial.lw);
  const [rightWidth, setRightWidth] = useState(initial.rw);

  const [pulling, setPulling] = useState<PullState | null>(null);
  const [pullWidth, setPullWidth] = useState(0);
  const pullWidthRef = useRef(0);
  const pullMovedRef = useRef(false);
  const pullExpandedRef = useRef(false);

  // 监听视口宽度变化（桌面 ↔ 移动端切换）
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (e.matches) {
        setLeftOpenRaw(false);
        setRightOpenRaw(false);
      } else {
        const cfg = loadSideConfig();
        setLeftOpenRaw(cfg.lo);
        setRightOpenRaw(cfg.ro);
      }
    };
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // 仅在桌面端持久化布局，避免手机访问覆盖桌面折叠偏好
  useEffect(() => {
    if (isMobile) return;
    try {
      localStorage.setItem(
        SIDE_KEY,
        JSON.stringify({ lo: leftOpen, ro: rightOpen, lw: leftWidth, rw: rightWidth }),
      );
    } catch {
      /* ignore */
    }
  }, [isMobile, leftOpen, rightOpen, leftWidth, rightWidth]);

  const setLeftOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setLeftOpenRaw((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (isMobile && resolved) setRightOpenRaw(false);
        return resolved;
      });
    },
    [isMobile],
  );

  const setRightOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setRightOpenRaw((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (isMobile && resolved) setLeftOpenRaw(false);
        return resolved;
      });
    },
    [isMobile],
  );

  const closeAll = useCallback(() => {
    setLeftOpenRaw(false);
    setRightOpenRaw(false);
  }, []);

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
  }, [setLeftOpen]);

  const startPull = useCallback(
    (side: "left" | "right") => (e: React.MouseEvent) => {
      if (isMobile) return;
      e.preventDefault();
      const wasCollapsed = side === "left" ? !leftOpen : !rightOpen;
      const startWidth = wasCollapsed ? 0 : side === "left" ? leftWidth : rightWidth;
      pullMovedRef.current = false;
      pullExpandedRef.current = !wasCollapsed;
      pullWidthRef.current = startWidth;
      setPullWidth(startWidth);
      setPulling({ side, startX: e.clientX, startWidth, wasCollapsed });
    },
    [isMobile, leftOpen, rightOpen, leftWidth, rightWidth],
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
        if (pulling.side === "left") setLeftOpenRaw(true);
        else setRightOpenRaw(true);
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
          if (side === "left") setLeftOpenRaw(true);
          else setRightOpenRaw(true);
        } else if (side === "left") {
          setLeftOpenRaw(false);
        } else {
          setRightOpenRaw(false);
        }
        return;
      }
      if (!expanded) return;
      if (live < SIDE_COLLAPSE_W) {
        if (side === "left") setLeftOpenRaw(false);
        else setRightOpenRaw(false);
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

  const toggleLeft = useCallback(() => setLeftOpen((p) => !p), [setLeftOpen]);
  const toggleRight = useCallback(() => setRightOpen((p) => !p), [setRightOpen]);

  return {
    isMobile,
    leftOpen,
    rightOpen,
    rightTab,
    setRightTab,
    setLeftOpen,
    setRightOpen,
    closeAll,
    toggleLeft,
    toggleRight,
    leftWidth,
    rightWidth,
    pulling,
    pullWidth,
    startPull,
  };
}
