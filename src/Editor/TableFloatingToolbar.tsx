import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  Table2,
  AlignLeft,
  AlignCenter,
  AlignRight,
  MoreVertical,
  Trash2,
} from "lucide-react";

const GRID_ROWS = 8;
const GRID_COLS = 10;

interface TableFloatingToolbarProps {
  editor: Editor;
  tableElement: HTMLElement;
  onClose: () => void;
  onContentChange?: (md: string) => void;
}

/**
 * 基于 ProseMirror 选区（或点击表格 DOM 映射回文档位置）精确定位当前表格节点，
 * 彻底修复多表格文档中调整第 N 个表格时误改写第 1 个表格的 Bug。
 */
function findTargetTable(
  editor: Editor,
  tableElement: HTMLElement,
): { pos: number; node: PMNode } | null {
  const { state, view } = editor;

  // 1. 优先沿当前选区向上查找所在 table 节点
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === "table") {
      return { pos: $from.before(depth), node };
    }
  }

  // 2. 兜底：通过 tableElement 的 DOM 位置反查对应的 ProseMirror table 节点
  try {
    const domPos = view.posAtDOM(tableElement, 0);
    const $pos = state.doc.resolve(Math.max(0, Math.min(domPos, state.doc.content.size)));
    for (let depth = $pos.depth; depth >= 0; depth--) {
      const node = $pos.node(depth);
      if (node.type.name === "table") {
        return { pos: $pos.before(depth), node };
      }
    }
    const after = $pos.nodeAfter;
    if (after && after.type.name === "table") {
      return { pos: $pos.pos, node: after };
    }
  } catch {
    /* DOM 已脱离文档时忽略 */
  }
  return null;
}

export function TableFloatingToolbar({
  editor,
  tableElement,
  onClose,
}: TableFloatingToolbarProps) {
  const runSafe = useCallback(
    (fn: (ed: Editor) => void) => {
      try {
        if (!editor || editor.isDestroyed) return;
        fn(editor);
      } catch {
        /* editor 已销毁时忽略 */
      }
    },
    [editor],
  );

  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showGridPicker, setShowGridPicker] = useState(false);
  const [hoverRow, setHoverRow] = useState(0);
  const [hoverCol, setHoverCol] = useState(0);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  // 每个浮层/容器使用独立 ref，消除旧版 gridPickerRef 重复挂载冲突
  const toolbarRef = useRef<HTMLDivElement>(null);
  const gridWrapperRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  /** 直接通过 ProseMirror 事务调整当前目标表格尺寸，保留单元格富文本与列对齐 */
  const handleResizeTable = useCallback(
    (targetRows: number, targetCols: number) => {
      runSafe((ed) => {
        const hit = findTargetTable(ed, tableElement);
        if (!hit) return;

        const { schema } = ed.state;
        const tableType = schema.nodes.table;
        const rowType = schema.nodes.tableRow;
        const headerType = schema.nodes.tableHeader || schema.nodes.tableCell;
        const cellType = schema.nodes.tableCell;
        const paragraphType = schema.nodes.paragraph;
        if (!tableType || !rowType || !cellType || !paragraphType) return;

        const oldRows: PMNode[] = [];
        hit.node.forEach((row) => oldRows.push(row));

        const colAligns: Array<string | null> = [];
        const firstRow = oldRows[0];
        if (firstRow) {
          firstRow.forEach((cell) => {
            colAligns.push((cell.attrs?.align as string | null) ?? null);
          });
        }

        const newRowNodes: PMNode[] = [];
        for (let r = 0; r < targetRows; r++) {
          const oldRow = oldRows[r];
          const oldCells: PMNode[] = [];
          if (oldRow) oldRow.forEach((c) => oldCells.push(c));

          const isHeaderRow = r === 0;
          const targetCellType = isHeaderRow ? headerType : cellType;
          const cells: PMNode[] = [];

          for (let c = 0; c < targetCols; c++) {
            const existing = oldCells[c];
            if (existing) {
              cells.push(targetCellType.create(existing.attrs, existing.content));
            } else {
              const align = colAligns[c] ?? null;
              const attrs = align ? { align } : undefined;
              cells.push(targetCellType.create(attrs, paragraphType.create()));
            }
          }
          newRowNodes.push(rowType.create(null, cells));
        }

        const newTable = tableType.create(hit.node.attrs, newRowNodes);
        const tr = ed.state.tr.replaceWith(hit.pos, hit.pos + hit.node.nodeSize, newTable);
        ed.view.dispatch(tr);
        ed.commands.focus();
      });
      setShowGridPicker(false);
    },
    [runSafe, tableElement],
  );

  const updatePosition = useCallback(() => {
    if (!tableElement.isConnected) {
      onClose();
      return;
    }
    const rect = tableElement.getBoundingClientRect();
    const toolbarHeight = toolbarRef.current?.offsetHeight || 36;
    setPos({
      top: Math.max(8, Math.round(rect.top - toolbarHeight - 4)),
      left: Math.max(8, Math.round(rect.left)),
    });
  }, [tableElement, onClose]);

  useLayoutEffect(() => {
    updatePosition();
  }, [updatePosition]);

  useEffect(() => {
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [updatePosition]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (toolbarRef.current && !toolbarRef.current.contains(target)) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [onClose]);

  const handleAlign = (align: "left" | "center" | "right") => {
    runSafe((ed) => {
      if (ed.isActive("tableCell") || ed.isActive("tableHeader")) {
        ed.chain().focus().setCellAttribute("align", align).run();
        return;
      }
      ed.chain()
        .focus()
        .command(({ tr, state }) => {
          const { $from } = state.selection;
          for (let depth = $from.depth; depth >= 0; depth--) {
            const node = $from.node(depth);
            if (node.type.name === "paragraph") {
              const p = $from.before(depth);
              tr.setNodeMarkup(p, undefined, { ...node.attrs, textAlign: align });
              return true;
            }
          }
          return false;
        })
        .run();
    });
  };

  const runMore = (fn: (ed: Editor) => void) => () => {
    runSafe(fn);
    setShowMoreMenu(false);
  };

  const toolbar = (
    <div
      ref={toolbarRef}
      className="table-floating-toolbar"
      style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 9999 }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="table-floating-toolbar-left">
        <div className="table-toolbar-grid-wrapper" ref={gridWrapperRef}>
          <button
            className={`table-toolbar-btn ${showGridPicker ? "active" : ""}`}
            title="调整表格大小"
            onClick={() => {
              setShowGridPicker((v) => !v);
              setShowMoreMenu(false);
            }}
          >
            <Table2 className="w-4 h-4" />
          </button>
          {showGridPicker && (
            <div className="table-grid-picker">
              <div className="table-grid-grid">
                {Array.from({ length: GRID_ROWS }, (_, row) => (
                  <div key={row} className="table-grid-row">
                    {Array.from({ length: GRID_COLS }, (_, col) => {
                      const isHovered = row < hoverRow && col < hoverCol;
                      return (
                        <div
                          key={col}
                          className={`table-grid-cell ${isHovered ? "hover" : ""}`}
                          onMouseEnter={() => {
                            setHoverRow(row + 1);
                            setHoverCol(col + 1);
                          }}
                          onClick={() => handleResizeTable(row + 1, col + 1)}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="table-grid-size">
                {hoverRow > 0 && hoverCol > 0 ? `${hoverRow} × ${hoverCol}` : "选择表格大小"}
              </div>
            </div>
          )}
        </div>
        <div className="table-toolbar-divider" />
        <button className="table-toolbar-btn" title="左对齐" onClick={() => handleAlign("left")}>
          <AlignLeft className="w-4 h-4" />
        </button>
        <button className="table-toolbar-btn" title="居中对齐" onClick={() => handleAlign("center")}>
          <AlignCenter className="w-4 h-4" />
        </button>
        <button className="table-toolbar-btn" title="右对齐" onClick={() => handleAlign("right")}>
          <AlignRight className="w-4 h-4" />
        </button>
      </div>
      <div className="table-floating-toolbar-right">
        <div className="table-toolbar-more-wrapper" ref={moreMenuRef}>
          <button
            className={`table-toolbar-btn ${showMoreMenu ? "active" : ""}`}
            title="更多操作"
            onClick={() => {
              setShowMoreMenu((v) => !v);
              setShowGridPicker(false);
            }}
          >
            <MoreVertical className="w-4 h-4" />
          </button>
          {showMoreMenu && (
            <div className="table-toolbar-dropdown">
              <button onClick={runMore((ed) => ed.chain().focus().addRowBefore().run())}>上方插入行</button>
              <button onClick={runMore((ed) => ed.chain().focus().addRowAfter().run())}>下方插入行</button>
              <div className="table-toolbar-dropdown-divider" />
              <button onClick={runMore((ed) => ed.chain().focus().addColumnBefore().run())}>左侧插入列</button>
              <button onClick={runMore((ed) => ed.chain().focus().addColumnAfter().run())}>右侧插入列</button>
              <div className="table-toolbar-dropdown-divider" />
              <button onClick={runMore((ed) => ed.chain().focus().deleteRow().run())}>删除行</button>
              <button onClick={runMore((ed) => ed.chain().focus().deleteColumn().run())}>删除列</button>
              <div className="table-toolbar-dropdown-divider" />
              <button onClick={runMore((ed) => ed.chain().focus().mergeCells().run())}>合并单元格</button>
              <button onClick={runMore((ed) => ed.chain().focus().splitCell().run())}>拆分单元格</button>
            </div>
          )}
        </div>
        <button
          className="table-toolbar-btn delete"
          title="删除表格"
          onClick={() => {
            runSafe((ed) => ed.chain().focus().deleteTable().run());
            onClose();
          }}
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  return createPortal(toolbar, document.body);
}
