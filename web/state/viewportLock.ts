/**
 * iPadOS / iOS Visual Viewport 锁定：
 * 解决 iPad 连接蓝牙键盘或触发输入法候选条/快捷键栏时，Safari WebKit 强行滚动
 * Visual Viewport 将整个 `#root` 顶出屏幕上沿、导致下半屏空白的问题。
 *
 * 机制：
 * - 实时将 `window.visualViewport.height` 与 `offsetTop` 同步到 CSS 变量 `--app-vh`、`--app-vv-top`；
 * - 配合 `#root { position: fixed; top: var(--app-vv-top, 0px); height: var(--app-vh, 100dvh); }`
 *   将工作台牢牢锚定在真实可视区域内；
 * - 聚焦编辑器或视口漂移时自动将 `window.scrollTo(0, 0)` 复位，确保滚动仅发生在编辑器内部容器。
 */

function isAppleTouchDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  // iPadOS 13+ 桌面模式 Safari 上报 MacIntel + maxTouchPoints > 1
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

/** 判定当前是否为 iPadOS / iOS 或粗指针触屏设备（统一各弹窗与输入控件判据） */
export function isTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (document.documentElement.dataset.iosViewport === "1") return true;
  if (isAppleTouchDevice()) return true;
  return Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

/** 判定当前是否为独立安装运行的 PWA（移动主屏幕或桌面安装应用） */
export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const mqStandalone = Boolean(window.matchMedia?.("(display-mode: standalone)").matches);
  return navStandalone || mqStandalone;
}

const MODAL_BACKDROP_SELECTOR = [
  ".math-dialog-overlay",
  ".link-dialog-overlay",
  ".ruby-dialog-overlay",
  ".table-dialog-overlay",
  ".fm-latex-modal-backdrop",
  '.fixed.inset-0[role="dialog"]',
].join(", ");

function findOpenModalBackdrop(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const direct = target.closest(MODAL_BACKDROP_SELECTOR) as HTMLElement | null;
  if (direct) return direct;
  const dialog = target.closest('[role="dialog"]') as HTMLElement | null;
  const parent = dialog?.parentElement;
  if (parent && parent.classList.contains("fixed") && parent.classList.contains("inset-0")) {
    return parent;
  }
  return null;
}

function canModalScrollInDirection(
  target: Element,
  boundary: HTMLElement,
  dx: number,
  dy: number,
): boolean {
  const vertical = Math.abs(dy) >= Math.abs(dx);
  let el: Element | null = target;
  while (el && el !== boundary) {
    const cs = window.getComputedStyle(el);
    if (vertical) {
      const oy = cs.overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
        if (dy > 0 && el.scrollTop > 0) return true;
        if (dy < 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      }
    } else {
      const ox = cs.overflowX;
      if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 1) {
        if (dx > 0 && el.scrollLeft > 0) return true;
        if (dx < 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

export function installViewportLock(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  const vv = window.visualViewport;
  if (!vv) return () => {};

  const appleTouch = isAppleTouchDevice();
  const root = document.documentElement;
  if (appleTouch) {
    root.dataset.iosViewport = "1";
  }

  let rafId = 0;
  let settleTimer = 0;
  let touchActive = false;
  let lastTouchX = 0;
  let lastTouchY = 0;

  const syncNow = () => {
    rafId = 0;
    const height = Math.max(200, Math.round(vv.height));
    const offsetTop = Math.max(0, Math.round(vv.offsetTop));

    // 仅在 iPadOS/iOS 或真实可视区与布局视口出现偏差时写入变量，桌面浏览器保持 100dvh 零干扰
    const drifted =
      appleTouch ||
      offsetTop > 0 ||
      Math.abs(vv.height - window.innerHeight) > 4;

    if (drifted) {
      root.style.setProperty("--app-vh", `${height}px`);
      root.style.setProperty("--app-vv-top", `${offsetTop}px`);
    } else {
      root.style.removeProperty("--app-vh");
      root.style.removeProperty("--app-vv-top");
    }

    // 严禁在手指拖拽期间调用 window.scrollTo(0, 0)：
    // Safari 正在跟随手指平移 Visual Viewport 时强行归零会触发逐帧来回拉扯抖动；
    // 改在松手后的 settle 阶段一次性复位。
    if (appleTouch && !touchActive && (window.scrollY !== 0 || window.scrollX !== 0)) {
      window.scrollTo(0, 0);
    }
  };

  const scheduleSync = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(syncNow);
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    touchActive = true;
    if (e.touches.length === 1) {
      lastTouchX = e.touches[0].clientX;
      lastTouchY = e.touches[0].clientY;
    }
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!appleTouch || e.touches.length !== 1) return;
    const modalBackdrop = findOpenModalBackdrop(e.target);
    if (!modalBackdrop || !(e.target instanceof Element)) return;

    const touch = e.touches[0];
    const dx = touch.clientX - lastTouchX;
    const dy = touch.clientY - lastTouchY;
    lastTouchX = touch.clientX;
    lastTouchY = touch.clientY;

    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    // 弹窗内可滚动容器未触顶/触底时放行原生滚动；
    // 其余区域（遮罩、顶栏、底栏或已到边界/无溢出的内容区）阻止 touchmove 透传到 Visual Viewport 引发橡皮筋抖动。
    if (!canModalScrollInDirection(e.target, modalBackdrop, dx, dy) && e.cancelable) {
      e.preventDefault();
    }
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (e.touches.length > 0) return;
    touchActive = false;
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(scheduleSync, 60);
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!appleTouch) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (
      target.isContentEditable ||
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.closest(".tiptap-editor, .cm-editor")
    ) {
      scheduleSync();
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(scheduleSync, 140);
    }
  };

  const onOrientationChange = () => {
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(scheduleSync, 180);
  };

  syncNow();
  vv.addEventListener("resize", scheduleSync);
  vv.addEventListener("scroll", scheduleSync);
  window.addEventListener("scroll", scheduleSync, { passive: true });
  window.addEventListener("orientationchange", onOrientationChange);
  document.addEventListener("focusin", onFocusIn, true);
  if (appleTouch) {
    document.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false, capture: true });
    document.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
    document.addEventListener("touchcancel", onTouchEnd, { passive: true, capture: true });
  }

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    window.clearTimeout(settleTimer);
    vv.removeEventListener("resize", scheduleSync);
    vv.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("orientationchange", onOrientationChange);
    document.removeEventListener("focusin", onFocusIn, true);
    if (appleTouch) {
      document.removeEventListener("touchstart", onTouchStart, true);
      document.removeEventListener("touchmove", onTouchMove, true);
      document.removeEventListener("touchend", onTouchEnd, true);
      document.removeEventListener("touchcancel", onTouchEnd, true);
    }
  };
}
