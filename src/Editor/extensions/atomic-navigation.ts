import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import {
  AtomicRangeSelection,
  atomicRangeSelectionDecorations,
  atomicSelectionPluginKey,
  computeRangeFromOriginAndTarget,
  createNormalizedSelection,
  getBlockUnitAt,
  getBodyStartOffset,
  isFirstPageConfigOpening,
  normalizeEndpoints,
  SET_SELECTION_ORIGIN_META,
  snapSelectionAroundRuby,
  type AtomicSelectionPluginState,
} from "./selection/model";
import {
  collapseSelectionOnEscape,
  deleteBlockAtomRangeAndPlaceCaret,
  handleAtomicBackspace,
  handleAtomicDelete,
  resolveAtomicShiftArrowSelection,
  resolveBlockAtomArrowNavigation,
  selectAllBodyContent,
} from "./selection/keyboard";
import {
  createPointerSelectionHandler,
  isSelectionClickSuppressed,
  suppressNextSelectionClick,
  syncDomSelectionToState,
} from "./selection/pointer";
import {
  classifySelectionDragMode,
  executeDragDropTransaction,
  isCopyModifierPressed,
  resolveDragSourceAtPoint,
  resolveDropTarget,
} from "./selection/drag";

export {
  AtomicRangeSelection,
  atomicRangeSelectionDecorations,
  atomicSelectionPluginKey,
  collapseSelectionOnEscape,
  computeRangeFromOriginAndTarget,
  createNormalizedSelection as createAtomicRangeOrTextSelection,
  createNormalizedSelection,
  deleteBlockAtomRangeAndPlaceCaret,
  getBlockUnitAt,
  getBodyStartOffset,
  handleAtomicBackspace,
  handleAtomicDelete,
  isFirstPageConfigOpening,
  isSelectionClickSuppressed,
  normalizeEndpoints,
  resolveAtomicShiftArrowSelection,
  resolveBlockAtomArrowNavigation,
  selectAllBodyContent,
  snapSelectionAroundRuby,
  suppressNextSelectionClick,
  syncDomSelectionToState,
  classifySelectionDragMode,
  executeDragDropTransaction,
  isCopyModifierPressed,
  resolveDragSourceAtPoint,
  resolveDropTarget,
};

export const AtomicNavigation = Extension.create({
  name: "atomicNavigation",
  priority: 210,

  addProseMirrorPlugins() {
    const editor = this.editor;
    const pointerHandler = createPointerSelectionHandler();

    return [
      new Plugin<AtomicSelectionPluginState>({
        key: atomicSelectionPluginKey,
        state: {
          init: (): AtomicSelectionPluginState => ({
            origin: null,
            focusedCompositeRange: null,
          }),
          apply: (tr, prev): AtomicSelectionPluginState => {
            const explicit = tr.getMeta(SET_SELECTION_ORIGIN_META) as
              | Partial<AtomicSelectionPluginState>
              | undefined;
            if (explicit) {
              return {
                origin: explicit.origin !== undefined ? explicit.origin : prev.origin,
                focusedCompositeRange:
                  explicit.focusedCompositeRange !== undefined
                    ? explicit.focusedCompositeRange
                    : prev.focusedCompositeRange,
              };
            }
            if (tr.docChanged) {
              return { origin: null, focusedCompositeRange: null };
            }
            if (tr.selectionSet) {
              // 外部（非本扩展）改变了选区时重置 origin 与复合聚焦态
              return { origin: null, focusedCompositeRange: null };
            }
            return prev;
          },
        },
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((tr) => tr.selectionSet || tr.docChanged)) return null;
          // 组字期间不强行改写选区（规范第 6.2 节）
          if ((editor.view as any)?.composing) return null;

          const sel = newState.selection;
          // 仅校正正文线性选区（TextSelection / AtomicRangeSelection），不干扰表格 CellSelection
          const isLinear =
            sel.constructor?.name === "TextSelection" || sel instanceof AtomicRangeSelection;
          if (!isLinear) return null;

          const { anchor, head } = normalizeEndpoints(newState.doc, sel.anchor, sel.head);
          if (anchor === sel.anchor && head === sel.head) return null;

          const nextSel = createNormalizedSelection(newState.doc, anchor, head);
          if (nextSel.eq(sel)) return null;
          return newState.tr.setSelection(nextSel).setMeta("addToHistory", false);
        },
        props: {
          decorations: (state) =>
            atomicRangeSelectionDecorations({
              doc: state.doc,
              selection: state.selection,
              pluginState: atomicSelectionPluginKey.getState(state),
            }),
          handleKeyDown: (_view, event) => {
            if (event.isComposing) return false;
            if (event.key === "Backspace" && !event.ctrlKey && !event.metaKey && !event.altKey) {
              return handleAtomicDelete(editor, "backward", Boolean(event.repeat));
            }
            if (event.key === "Delete" && !event.ctrlKey && !event.metaKey && !event.altKey) {
              return handleAtomicDelete(editor, "forward", Boolean(event.repeat));
            }
            return false;
          },
          handleDOMEvents: {
            mousedown: (view, event) => pointerHandler.handleMouseDown(view, event),
            mousemove: (view, event) => pointerHandler.handleMouseMoveHover(view, event),
            mouseleave: (view) => pointerHandler.handleMouseLeave(view),
            mouseup: (view) => {
              pointerHandler.handleMouseUpFallback(view);
              return false;
            },
          },
        },
        view: () => ({
          update: (view, prevState) => {
            if (
              !view.state.selection.eq(prevState.selection) &&
              view.state.selection instanceof AtomicRangeSelection &&
              !(view as any).composing
            ) {
              syncDomSelectionToState(view);
            }
          },
          destroy: () => {
            pointerHandler.destroy();
          },
        }),
      }),
    ];
  },

  addKeyboardShortcuts() {
    const dispatchOutcome = (
      outcome: ReturnType<typeof resolveBlockAtomArrowNavigation>,
    ): boolean => {
      if (!outcome.handled) return false;
      if (outcome.selection) {
        const { state, view } = this.editor;
        const tr = state.tr
          .setSelection(outcome.selection)
          .setMeta("addToHistory", false)
          .setMeta(SET_SELECTION_ORIGIN_META, {
            origin: outcome.origin ?? null,
            focusedCompositeRange: outcome.focusedCompositeRange ?? null,
          });
        view.dispatch(tr.scrollIntoView());
        syncDomSelectionToState(view);
      }
      return true;
    };

    const navigate = (dir: "up" | "down" | "left" | "right") => () => {
      const { state, view } = this.editor;
      let atEdge = false;
      if (dir === "up" || dir === "down") {
        try {
          atEdge = view.endOfTextblock(dir);
        } catch {
          atEdge = false;
        }
      }
      const outcome = resolveBlockAtomArrowNavigation(
        {
          doc: state.doc,
          selection: state.selection,
          pluginState: atomicSelectionPluginKey.getState(state),
        },
        dir,
        atEdge,
      );
      return dispatchOutcome(outcome);
    };

    const extendSelection = (dir: "up" | "down" | "left" | "right") => () => {
      const { state, view } = this.editor;
      let atEdge = false;
      if (dir === "up" || dir === "down") {
        try {
          atEdge = view.endOfTextblock(dir);
        } catch {
          atEdge = false;
        }
      }
      const outcome = resolveAtomicShiftArrowSelection(
        {
          doc: state.doc,
          selection: state.selection,
          pluginState: atomicSelectionPluginKey.getState(state),
        },
        dir,
        atEdge,
      );
      return dispatchOutcome(outcome);
    };

    return {
      ArrowUp: navigate("up"),
      ArrowDown: navigate("down"),
      ArrowLeft: navigate("left"),
      ArrowRight: navigate("right"),
      "Shift-ArrowUp": extendSelection("up"),
      "Shift-ArrowDown": extendSelection("down"),
      "Shift-ArrowLeft": extendSelection("left"),
      "Shift-ArrowRight": extendSelection("right"),
      "Mod-a": ({ editor }) => selectAllBodyContent(editor),
      Escape: ({ editor }) => collapseSelectionOnEscape(editor),
    };
  },
});
