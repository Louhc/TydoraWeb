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

    if (appleTouch && (window.scrollY !== 0 || window.scrollX !== 0)) {
      window.scrollTo(0, 0);
    }
  };

  const scheduleSync = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(syncNow);
    }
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

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    window.clearTimeout(settleTimer);
    vv.removeEventListener("resize", scheduleSync);
    vv.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("scroll", scheduleSync);
    window.removeEventListener("orientationchange", onOrientationChange);
    document.removeEventListener("focusin", onFocusIn, true);
  };
}
