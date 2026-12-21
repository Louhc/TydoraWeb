export interface CtrlTapKeyEvent {
  key: string;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  preventDefault?: () => void;
}

export interface CtrlTapOptions<T> {
  resolve: (state: { doc?: any; selection: unknown } | null | undefined) => T | null;
  getKey: (target: T) => string | number;
  onTrigger: (target: T) => void;
}

/**
 * 通用「选中目标时单按一下 Ctrl 键触发编辑」状态机：
 * - 仅在 keydown Control 时命中目标、期间无其他按键/指针/选区变化/失焦、
 *   且 keyup Control 时仍命中同一目标（同 key）才触发；
 * - Ctrl+C / Ctrl+X / Ctrl+A / Ctrl+滚轮 / 弹窗内 Ctrl+Enter 关闭后松开 Ctrl 均不误触发。
 */
export function createCtrlTapController<T>(options: CtrlTapOptions<T>) {
  let pendingKey: string | number | null = null;

  const cancel = () => {
    pendingKey = null;
  };

  return {
    cancel,
    syncState(state: { doc?: any; selection: unknown } | null | undefined) {
      if (pendingKey === null) return;
      const target = options.resolve(state);
      if (!target || options.getKey(target) !== pendingKey) {
        pendingKey = null;
      }
    },
    handleKeyDown(
      state: { doc?: any; selection: unknown } | null | undefined,
      event: CtrlTapKeyEvent,
    ): boolean {
      if (event.key !== "Control") {
        pendingKey = null;
        return false;
      }
      if (event.repeat) return false;
      if (event.altKey || event.shiftKey || event.metaKey || event.isComposing) {
        pendingKey = null;
        return false;
      }
      const target = options.resolve(state);
      pendingKey = target ? options.getKey(target) : null;
      return false;
    },
    handleKeyUp(
      state: { doc?: any; selection: unknown } | null | undefined,
      event: CtrlTapKeyEvent,
    ): boolean {
      if (event.key !== "Control") return false;
      const expectedKey = pendingKey;
      pendingKey = null;
      if (expectedKey === null || event.altKey || event.shiftKey || event.metaKey || event.isComposing) {
        return false;
      }
      const target = options.resolve(state);
      if (!target || options.getKey(target) !== expectedKey) return false;
      event.preventDefault?.();
      options.onTrigger(target);
      return true;
    },
  };
}
