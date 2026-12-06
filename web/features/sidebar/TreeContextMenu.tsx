import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";

export interface TreeContextMenuItem {
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  children?: TreeContextMenuItem[];
}

interface TreeContextMenuProps {
  x: number;
  y: number;
  items: TreeContextMenuItem[];
  onClose: () => void;
}

/**
 * 文件树右键菜单（迁移自桌面端 Tydora `Sidebar.tsx` `ContextMenu`）：
 * - Portal 渲染到 `document.body`，避免被侧栏 `overflow-hidden` 裁切；
 * - `useLayoutEffect` 视口边界夹取（主菜单与二级子菜单均不溢出视口）；
 * - 外部 mousedown、窗口失焦、任意非修饰键按下自动收起。
 */
export default function TreeContextMenu({ x, y, items, onClose }: TreeContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [subMenuPos, setSubMenuPos] = useState<{ top: number; left: number } | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const cancelSubClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleSubClose = () => {
    cancelSubClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenIndex(null);
      setSubMenuPos(null);
      closeTimerRef.current = null;
    }, 120);
  };

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || subRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const isModifier = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(e.key);
      if (!isModifier) onClose();
    };
    const onBlur = () => onClose();
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
      cancelSubClose();
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    const rect = menu.getBoundingClientRect();
    const GAP = 6;
    let left = x;
    let top = y;
    if (left + rect.width > window.innerWidth - GAP) left = x - rect.width;
    if (top + rect.height > window.innerHeight - GAP) top = y - rect.height;
    left = Math.max(GAP, Math.round(left));
    top = Math.max(GAP, Math.round(top));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }, [x, y]);

  useLayoutEffect(() => {
    const sub = subRef.current;
    if (openIndex === null || !subMenuPos || !sub) return;
    const rect = sub.getBoundingClientRect();
    const GAP = 6;
    let top = subMenuPos.top;
    let left = subMenuPos.left;
    if (top + rect.height > window.innerHeight - GAP) {
      top = Math.max(GAP, window.innerHeight - GAP - rect.height);
    }
    if (left + rect.width > window.innerWidth - GAP) {
      const parentRect = menuRef.current?.getBoundingClientRect();
      left = parentRect
        ? Math.max(GAP, parentRect.left - rect.width - 4)
        : Math.max(GAP, window.innerWidth - GAP - rect.width);
    }
    sub.style.top = `${Math.round(top)}px`;
    sub.style.left = `${Math.round(left)}px`;
  }, [openIndex, subMenuPos]);

  const handleItemMouseEnter = (
    e: React.MouseEvent<HTMLDivElement>,
    index: number,
    hasChildren: boolean,
  ) => {
    cancelSubClose();
    if (!hasChildren) {
      setOpenIndex(null);
      setSubMenuPos(null);
      return;
    }
    const itemRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const GAP = 4;
    const SUB_EST_W = 196;
    let left = itemRect.right + GAP;
    if (left + SUB_EST_W > window.innerWidth - GAP) {
      left = Math.max(GAP, itemRect.left - GAP - SUB_EST_W);
    }
    setSubMenuPos({ top: itemRect.top, left });
    setOpenIndex(index);
  };

  return createPortal(
    <div
      ref={menuRef}
      className="tree-context-menu"
      role="menu"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {items.map((item, i) => {
        const hasChildren = Boolean(item.children && item.children.length > 0);
        return (
          <div key={`${item.label}-${i}`}>
            {item.separator && <div className="tree-context-menu-divider" />}
            <div
              role="menuitem"
              aria-disabled={item.disabled || undefined}
              className={`tree-context-menu-item${item.danger ? " danger" : ""}${
                item.disabled ? " disabled" : ""
              }${hasChildren ? " has-submenu" : ""}${openIndex === i ? " open" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                if (item.onClick) {
                  item.onClick();
                  onClose();
                }
              }}
              onMouseEnter={(e) => handleItemMouseEnter(e, i, hasChildren)}
              onMouseLeave={hasChildren ? scheduleSubClose : undefined}
            >
              {item.icon && <span className="tree-context-menu-icon">{item.icon}</span>}
              <span className="tree-context-menu-label">{item.label}</span>
              {item.shortcut && !hasChildren && (
                <span className="tree-context-menu-shortcut">{item.shortcut}</span>
              )}
              {hasChildren && (
                <span className="tree-context-menu-chevron">
                  <ChevronRight className="w-3.5 h-3.5" />
                </span>
              )}
            </div>
            {hasChildren &&
              openIndex === i &&
              subMenuPos &&
              createPortal(
                <div
                  ref={subRef}
                  role="menu"
                  className="tree-context-submenu"
                  style={{ top: subMenuPos.top, left: subMenuPos.left }}
                  onMouseEnter={cancelSubClose}
                  onMouseLeave={scheduleSubClose}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  {item.children!.map((child, j) => (
                    <div key={`${child.label}-${j}`}>
                      {child.separator && <div className="tree-context-menu-divider" />}
                      <div
                        role="menuitem"
                        aria-disabled={child.disabled || undefined}
                        className={`tree-context-menu-item${child.danger ? " danger" : ""}${
                          child.disabled ? " disabled" : ""
                        }`}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (child.disabled) return;
                          child.onClick?.();
                          onClose();
                        }}
                      >
                        {child.icon && <span className="tree-context-menu-icon">{child.icon}</span>}
                        <span className="tree-context-menu-label">{child.label}</span>
                      </div>
                    </div>
                  ))}
                </div>,
                document.body,
              )}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
