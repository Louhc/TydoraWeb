import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { BookOpen, ChevronDown, ChevronUp, FileText } from "lucide-react";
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
  const [noteWidth, setNoteWidth] = useState(42);
  const [mobilePane, setMobilePane] = useState<"notes" | "pdf">("notes");
  const [metaOpen, setMetaOpen] = useState(false);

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
    setMobilePane("notes");
    onToast(`已添加第 ${anchor.pageIndex + 1} 页引用`, "success");
  }, [editorRef, onToast, readOnly, sourceRef]);

  useEffect(() => {
    const onPaperRefClick = (event: Event) => {
      const anchor = normalizePaperRef((event as CustomEvent).detail?.anchor);
      if (!anchor) {
        onToast("引用数据无效或 Anchor 不存在", "danger");
        return;
      }
      const jump = () => void viewerRef.current?.jumpToAnchor(anchor);
      if (window.innerWidth < 900) {
        setMobilePane("pdf");
        requestAnimationFrame(() => requestAnimationFrame(jump));
      } else {
        jump();
      }
    };
    window.addEventListener("paper-ref-click", onPaperRefClick);
    return () => window.removeEventListener("paper-ref-click", onPaperRefClick);
  }, [onToast]);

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

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (window.innerWidth < 900 || event.button !== 0) return;
    event.preventDefault();
    const root = rootRef.current;
    if (!root) return;
    const bounds = root.getBoundingClientRect();
    const onMove = (moveEvent: PointerEvent) => {
      const percent = (moveEvent.clientX - bounds.left) / Math.max(1, bounds.width) * 100;
      setNoteWidth(Math.max(28, Math.min(65, percent)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.style.removeProperty("user-select");
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  const metadataFields = [
    { key: "title", label: "论文标题", value: meta.title, placeholder: "论文标题" },
    { key: "authors", label: "作者", value: meta.authors.join(", "), placeholder: "Alice, Bob" },
    { key: "year", label: "年份", value: meta.year?.toString() || "", placeholder: "2026" },
    { key: "venue", label: "Venue", value: meta.venue, placeholder: "会议或期刊" },
    { key: "doi", label: "DOI", value: meta.doi, placeholder: "10.…" },
    { key: "arxivId", label: "arXiv ID", value: meta.arxivId, placeholder: "2601.…" },
  ] as const;

  return (
    <div ref={rootRef} className="paper-workspace" data-doc-type="paper">
      <div className="paper-mobile-tabs" role="tablist" aria-label="论文工作区">
        <button type="button" role="tab" aria-selected={mobilePane === "notes"} className={mobilePane === "notes" ? "active" : ""} onClick={() => setMobilePane("notes")}><FileText />笔记</button>
        <button type="button" role="tab" aria-selected={mobilePane === "pdf"} className={mobilePane === "pdf" ? "active" : ""} onClick={() => { captureEditorSelection(); setMobilePane("pdf"); }}><BookOpen />PDF</button>
      </div>

      <section className={`paper-note-pane ${mobilePane === "notes" ? "mobile-active" : ""}`} style={{ flexBasis: `${noteWidth}%` }} aria-label="论文笔记">
        <div className="paper-meta-heading">
          <button type="button" onClick={() => setMetaOpen((value) => !value)} aria-expanded={metaOpen}>
            <BookOpen />
            <span>{meta.title || "论文笔记"}</span>
            {metaOpen ? <ChevronUp /> : <ChevronDown />}
          </button>
          <span>{meta.pdfHash ? `PDF ${meta.pdfHash.slice(0, 8)}` : "尚未添加 PDF"}</span>
        </div>
        {metaOpen && (
          <div className="paper-meta-form">
            {metadataFields.map((field) => (
              <label key={field.key}>
                <span>{field.label}</span>
                <input
                  value={field.value}
                  placeholder={field.placeholder}
                  readOnly={readOnly}
                  inputMode={field.key === "year" ? "numeric" : undefined}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (field.key === "authors") changeMeta({ authors: value.split(/[,，]/).map((item) => item.trim()).filter(Boolean) });
                    else if (field.key === "year") changeMeta({ year: /^\d{1,4}$/.test(value) ? Number(value) : null });
                    else if (field.key === "title") changeMeta({ title: value });
                    else if (field.key === "venue") changeMeta({ venue: value });
                    else if (field.key === "doi") changeMeta({ doi: value });
                    else changeMeta({ arxivId: value });
                  }}
                />
              </label>
            ))}
          </div>
        )}
        <div className="paper-editor-host">{children}</div>
      </section>

      <div className="paper-splitter" role="separator" aria-label="调整笔记与 PDF 宽度" aria-orientation="vertical" onPointerDown={startResize} />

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
