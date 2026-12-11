import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { BookOpen, FileText } from "lucide-react";
import {
  normalizePaperRef,
  serializePaperRef,
  updatePaperMeta,
  type PaperMeta,
  type PaperReadingProgress,
  type PaperRefAnchor,
} from "@shared/paper-format";
import { notesApi } from "../../api/notesApi";
import type { EditorMode } from "../../editor/commands";
import type { WebEditorHandle } from "../../web-editor";
import type { WebSourceHandle } from "../../web-source-editor";
import PdfViewer, { type PdfViewerHandle } from "./PdfViewer";
import { constrainPaperNotesPercent } from "./reader/paperWorkspace";
import { readPaperReaderState, updatePaperReaderState } from "./reader/paperReaderState";

interface PaperWorkspaceProps {
  slug: string;
  md: string;
  meta: PaperMeta;
  mode: EditorMode;
  readOnly: boolean;
  editorRef: RefObject<WebEditorHandle | null>;
  sourceRef: RefObject<WebSourceHandle | null>;
  onChange: (md: string) => void;
  onToast: (message: string, type?: "success" | "info" | "danger") => void;
  children: ReactNode;
}

type EditorSelectionSnapshot =
  | { mode: "wysiwym"; from: number; to: number }
  | { mode: "source"; from: number; to: number };

function escapeSourceText(value: string): string {
  return value.replace(/[\\`*_$~{}\[\]<>|&]/g, "\\$&");
}

export default function PaperWorkspace({
  slug,
  md,
  meta,
  mode,
  readOnly,
  editorRef,
  sourceRef,
  onChange,
  onToast,
  children,
}: PaperWorkspaceProps) {
  const viewerRef = useRef<PdfViewerHandle | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mdRef = useRef(md);
  mdRef.current = md;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const selectionRef = useRef<EditorSelectionSnapshot | null>(null);
  const [noteWidth, setNoteWidth] = useState(() => {
    if (typeof window === "undefined") return 44;
    try {
      return readPaperReaderState(window.localStorage, slug, meta.pdfHash).notesPercent;
    } catch {
      return 44;
    }
  });
  const noteWidthRef = useRef(noteWidth);
  const preferredNoteWidthRef = useRef(noteWidth);
  noteWidthRef.current = noteWidth;
  const [mobilePane, setMobilePane] = useState<"notes" | "pdf">("notes");
  const mobilePaneRef = useRef(mobilePane);
  const mobileScrollRef = useRef<{ notes: number; pdf: number | null }>({ notes: 0, pdf: null });

  const changeMeta = useCallback((patch: Partial<Omit<PaperMeta, "schema" | "readingProgress">> & {
    readingProgress?: Partial<PaperReadingProgress>;
  }) => {
    const next = updatePaperMeta(mdRef.current, patch);
    if (next !== mdRef.current) onChange(next);
  }, [onChange]);

  const captureEditorSelection = useCallback(() => {
    if (modeRef.current === "source") {
      const selection = sourceRef.current?.getSelection();
      if (selection) selectionRef.current = { mode: "source", from: selection.from, to: selection.to };
      return;
    }
    const editor = editorRef.current?.getEditor();
    if (editor && !editor.isDestroyed) {
      selectionRef.current = {
        mode: "wysiwym",
        from: editor.state.selection.from,
        to: editor.state.selection.to,
      };
    }
  }, [editorRef, sourceRef]);

  const selectMobilePane = useCallback((next: "notes" | "pdf") => {
    const root = rootRef.current;
    if (!root || mobilePaneRef.current === next) return;
    const notes = root.querySelector<HTMLElement>(".paper-note-pane .tiptap-editor, .paper-note-pane .cm-scroller");
    const pdf = root.querySelector<HTMLElement>(".pdf-scroller");
    if (mobilePaneRef.current === "notes" && notes) mobileScrollRef.current.notes = notes.scrollTop;
    if (mobilePaneRef.current === "pdf") mobileScrollRef.current.pdf = viewerRef.current?.getScrollTop() ?? pdf?.scrollTop ?? 0;
    mobilePaneRef.current = next;
    setMobilePane(next);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (mobilePaneRef.current !== next) return;
      if (next === "notes" && notes) notes.scrollTo({ top: mobileScrollRef.current.notes, behavior: "instant" });
      const savedPdf = mobileScrollRef.current.pdf;
      if (next === "pdf" && savedPdf !== null) {
        if (viewerRef.current) viewerRef.current.restoreScrollTop(savedPdf);
        else if (pdf) pdf.scrollTo({ top: savedPdf, behavior: "instant" });
      }
    }));
  }, []);

  const insertAnchor = useCallback((anchor: PaperRefAnchor) => {
    if (readOnly) {
      onToast("当前文档为只读，无法添加论文引用", "danger");
      return;
    }
    const quote = anchor.quote?.replace(/\s+/g, " ").trim() || "";
    const trailingText = `${quote ? ` “${quote}”` : ""} `;
    const snapshot = selectionRef.current;
    window.getSelection()?.removeAllRanges();

    if (modeRef.current === "source") {
      const sourceTrailingText = `${quote ? ` “${escapeSourceText(quote)}”` : ""} `;
      const source = sourceRef.current;
      if (!source) {
        onToast("源码编辑器尚未就绪，请稍后重试", "danger");
        return;
      }
      if (snapshot?.mode === "source") source.select(snapshot.from, snapshot.to);
      source.replaceRange(
        source.getSelection().from,
        source.getSelection().to,
        serializePaperRef(anchor) + sourceTrailingText,
      );
      source.focus();
    } else {
      const editor = editorRef.current?.getEditor();
      if (!editor || editor.isDestroyed) {
        onToast("笔记编辑器尚未就绪，请稍后重试", "danger");
        return;
      }
      let chain = editor.chain();
      if (snapshot?.mode === "wysiwym") {
        const max = editor.state.doc.content.size;
        chain = chain.setTextSelection({
          from: Math.max(0, Math.min(snapshot.from, max)),
          to: Math.max(0, Math.min(snapshot.to, max)),
        });
      }
      const inserted = chain.insertContent([
        { type: "paperRef", attrs: anchor },
        { type: "text", text: trailingText },
      ]).focus().run();
      if (!inserted) {
        onToast("无法在当前位置插入引用，请将光标移到正文后重试", "danger");
        return;
      }
    }
    selectMobilePane("notes");
    onToast(`已添加第 ${anchor.pageIndex + 1} 页引用`, "success");
  }, [editorRef, onToast, readOnly, selectMobilePane, sourceRef]);

  useEffect(() => {
    const onPaperRefClick = (event: Event) => {
      const anchor = normalizePaperRef((event as CustomEvent).detail?.anchor);
      if (!anchor) {
        onToast("引用数据无效或 Anchor 不存在", "danger");
        return;
      }
      const jump = () => void viewerRef.current?.jumpToAnchor(anchor);
      if (window.innerWidth < 900) {
        selectMobilePane("pdf");
        requestAnimationFrame(() => requestAnimationFrame(jump));
      } else {
        jump();
      }
    };
    window.addEventListener("paper-ref-click", onPaperRefClick);
    return () => window.removeEventListener("paper-ref-click", onPaperRefClick);
  }, [onToast, selectMobilePane]);

  const uploadPdf = useCallback(async (file: File) => {
    try {
      const uploaded = await notesApi.uploadPaperPdf(slug, file);
      changeMeta({
        pdfUrl: uploaded.url,
        pdfHash: uploaded.pdfHash,
        pageCount: null,
        readingProgress: { pageIndex: 0, offsetRatio: 0 },
      });
      onToast("PDF 已保存到 Assets；旧版 PDF 资产保留，旧引用会按哈希校验。", "success");
    } catch (error) {
      onToast(`PDF 上传失败：${(error as Error).message}`, "danger");
    }
  }, [changeMeta, onToast, slug]);

  const applyNoteWidth = useCallback((value: number, remember = true) => {
    const root = rootRef.current;
    const width = root ? root.clientWidth - 9 : 0;
    if (remember) preferredNoteWidthRef.current = value;
    const next = constrainPaperNotesPercent(value, width, window.innerWidth);
    noteWidthRef.current = next;
    setNoteWidth(next);
    return next;
  }, []);

  useEffect(() => {
    let preferred = 44;
    try {
      preferred = readPaperReaderState(window.localStorage, slug, meta.pdfHash).notesPercent;
    } catch {
      preferred = 44;
    }
    preferredNoteWidthRef.current = preferred;
    applyNoteWidth(preferred, false);
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver(() => applyNoteWidth(preferredNoteWidthRef.current, false));
    observer.observe(root);
    return () => observer.disconnect();
  }, [applyNoteWidth, meta.pdfHash, slug]);

  const persistNoteWidth = useCallback(() => {
    try {
      updatePaperReaderState(window.localStorage, slug, meta.pdfHash, { notesPercent: preferredNoteWidthRef.current });
    } catch {
      return;
    }
  }, [meta.pdfHash, slug]);

  const startResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (window.innerWidth < 900 || event.button !== 0) return;
    event.preventDefault();
    const root = rootRef.current;
    if (!root) return;
    const splitter = event.currentTarget;
    const bounds = root.getBoundingClientRect();
    splitter.setPointerCapture(event.pointerId);
    root.setAttribute("data-resizing", "true");
    const onMove = (moveEvent: PointerEvent) => {
      const percent = (moveEvent.clientX - bounds.left) / Math.max(1, bounds.width) * 100;
      applyNoteWidth(percent);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      root.removeAttribute("data-resizing");
      persistNoteWidth();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
  };

  const onSplitterKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
    event.preventDefault();
    applyNoteWidth(event.key === "Home" ? 44 : noteWidthRef.current + (event.key === "ArrowLeft" ? -2 : 2));
    persistNoteWidth();
  };

  const onMobileTabsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    if (!(event.target as HTMLElement).matches('[role="tab"]')) return;
    event.preventDefault();
    const next = event.key === "Home"
      ? "notes"
      : event.key === "End"
        ? "pdf"
        : mobilePaneRef.current === "notes" ? "pdf" : "notes";
    if (next === "pdf") captureEditorSelection();
    selectMobilePane(next);
    requestAnimationFrame(() => {
      rootRef.current?.querySelectorAll<HTMLButtonElement>(".paper-mobile-tabs [role='tab']")[next === "notes" ? 0 : 1]?.focus();
    });
  };

  return (
    <div ref={rootRef} className="paper-workspace" data-doc-type="paper">
      <div className="paper-mobile-tabs" role="tablist" aria-label="论文工作区" onKeyDown={onMobileTabsKeyDown}>
        <button type="button" role="tab" aria-selected={mobilePane === "notes"} tabIndex={mobilePane === "notes" ? 0 : -1} className={mobilePane === "notes" ? "active" : ""} onClick={() => selectMobilePane("notes")}><FileText />笔记</button>
        <button type="button" role="tab" aria-selected={mobilePane === "pdf"} tabIndex={mobilePane === "pdf" ? 0 : -1} className={mobilePane === "pdf" ? "active" : ""} onClick={() => { captureEditorSelection(); selectMobilePane("pdf"); }}><BookOpen />PDF</button>
      </div>

      <section className={`paper-note-pane ${mobilePane === "notes" ? "mobile-active" : ""}`} style={{ flexBasis: `${noteWidth}%` }} aria-label="论文笔记">
        {mode === "source" && (
          <div className="paper-meta-heading">
            <div className="paper-meta-source-title">
              <BookOpen />
              <span>{meta.title || "论文笔记"}</span>
            </div>
            <span>{meta.pdfHash ? `PDF ${meta.pdfHash.slice(0, 8)}` : "尚未添加 PDF"}</span>
          </div>
        )}
        <div className="paper-editor-host">{children}</div>
      </section>

      <button
        type="button"
        className="paper-splitter"
        role="separator"
        aria-label="调整笔记与 PDF 宽度"
        aria-orientation="vertical"
        aria-valuemin={20}
        aria-valuemax={80}
        aria-valuenow={Math.round(noteWidth)}
        aria-valuetext={`笔记 ${Math.round(noteWidth)}%，PDF ${Math.round(100 - noteWidth)}%`}
        title="拖动调整分栏；双击或按 Home 恢复默认比例；左右方向键微调"
        onPointerDown={startResize}
        onKeyDown={onSplitterKeyDown}
        onDoubleClick={() => { applyNoteWidth(44); persistNoteWidth(); }}
      />

      <section className={`paper-pdf-pane ${mobilePane === "pdf" ? "mobile-active" : ""}`} aria-label="论文 PDF">
        <PdfViewer
          ref={viewerRef}
          meta={meta}
          readOnly={readOnly}
          onMetaChange={changeMeta}
          onUpload={uploadPdf}
          onToast={onToast}
          onBeforeInteract={captureEditorSelection}
          onCreateAnchor={insertAnchor}
        />
      </section>
    </div>
  );
}
