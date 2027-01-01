import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

export interface UseModalDismissOptions {
  /** 弹窗是否打开（默认 true，适用于条件渲染弹窗） */
  open?: boolean;
  /** 是否有未保存改动；false 时点遮罩或单次 Esc 立即关闭，true 时防误触拦截 */
  dirty?: boolean;
  /** 触发关闭的回调 */
  onClose: () => void;
  /** 是否在捕获阶段监听 Escape（默认 false） */
  captureEscape?: boolean;
}

export interface UseModalDismissResult {
  /** 绑定在遮罩层容器上（自动防止内部拖选文字出界松手误关） */
  backdropProps: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onClick: (e: MouseEvent<HTMLElement>) => void;
  };
  /** 拦截误触时的短暂轻抖状态（配合 `.modal-nudge` 类） */
  nudging: boolean;
  /** 防误触提示文案（仅在有未保存改动被拦截时短时显示，否则为 null） */
  dismissHint: string | null;
}

/**
 * 轻量无感型弹窗防误关 Hook：
 * 1. 修复「弹窗内拖选文字划到外部遮罩松手触发关闭」——仅当 pointerdown 与 click 均落在遮罩自身才视为点击外部；
 * 2. 忽略中文输入法合成态（`isComposing` / `keyCode === 229`）的 Esc；
 * 3. 无未保存改动时点击遮罩或按一次 Esc 立即关闭；有未保存改动时点遮罩轻抖提示不关闭、Esc 需 2 秒内连按两次确认放弃。
 */
export function useModalDismiss({
  open = true,
  dirty = false,
  onClose,
  captureEscape = false,
}: UseModalDismissOptions): UseModalDismissResult {
  const pointerDownOnBackdropRef = useRef(false);
  const escArmedRef = useRef(false);
  const escTimerRef = useRef<number | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);

  const [nudging, setNudging] = useState(false);
  const [dismissHint, setDismissHint] = useState<string | null>(null);

  const clearTimers = useCallback(() => {
    if (escTimerRef.current !== null) {
      window.clearTimeout(escTimerRef.current);
      escTimerRef.current = null;
    }
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = null;
    }
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
    escArmedRef.current = false;
  }, []);

  useEffect(() => {
    if (!open || !dirty) {
      clearTimers();
      setNudging(false);
      setDismissHint(null);
    }
  }, [open, dirty, clearTimers]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const triggerNudge = useCallback((message: string) => {
    setNudging(false);
    requestAnimationFrame(() => setNudging(true));
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    nudgeTimerRef.current = window.setTimeout(() => {
      setNudging(false);
      nudgeTimerRef.current = null;
    }, 320);

    setDismissHint(message);
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      setDismissHint(null);
      hintTimerRef.current = null;
    }, 2200);
  }, []);

  const onPointerDown = useCallback((e: PointerEvent<HTMLElement>) => {
    pointerDownOnBackdropRef.current = e.target === e.currentTarget;
  }, []);

  const onClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const startedOnBackdrop = pointerDownOnBackdropRef.current;
      pointerDownOnBackdropRef.current = false;
      if (!startedOnBackdrop || e.target !== e.currentTarget) return;
      if (dirty) {
        triggerNudge("有未保存修改，请点取消或连按两次 Esc 关闭");
        return;
      }
      onClose();
    },
    [dirty, onClose, triggerNudge],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!dirty) {
        onClose();
        return;
      }
      if (escArmedRef.current) {
        clearTimers();
        setDismissHint(null);
        onClose();
        return;
      }
      escArmedRef.current = true;
      triggerNudge("再按一次 Esc 放弃修改");
      if (escTimerRef.current !== null) window.clearTimeout(escTimerRef.current);
      escTimerRef.current = window.setTimeout(() => {
        escArmedRef.current = false;
        escTimerRef.current = null;
      }, 2200);
    };
    window.addEventListener("keydown", onKeyDown, captureEscape);
    return () => window.removeEventListener("keydown", onKeyDown, captureEscape);
  }, [open, dirty, onClose, captureEscape, clearTimers, triggerNudge]);

  return {
    backdropProps: { onPointerDown, onClick },
    nudging,
    dismissHint,
  };
}
