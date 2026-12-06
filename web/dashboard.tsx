// Tydora Blog Dashboard —— 极简三栏写作工作台（单文件 < 200 行）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Lock, RefreshCw } from "lucide-react";
import WebEditor, { type WebEditorHandle } from "./web-editor";
import WebSourceEditor, { type WebSourceHandle } from "./web-source-editor";
import WebContextMenu from "./web-context-menu";
import WebXhsPanel from "./web-xhs-panel";
import Sidebar from "./features/sidebar/Sidebar";
import HeaderBar from "./features/toolbar/HeaderBar";
import FormatToolbar from "./features/toolbar/FormatToolbar";
import RightDrawer, { type RightDrawerTab } from "./features/inspector/RightDrawer";
import { DeleteModal, FindReplaceBar, ToastStack, type ToastItem } from "./features/overlays/Overlays";
import { useNoteStore } from "./state/useNoteStore";
import { useSidebarLayout } from "./state/useSidebarLayout";
import { useTheme } from "./state/useTheme";
import { useFindReplace } from "./state/useFindReplace";
import { uploadAndInsertImage, type CommandContext, type EditorMode } from "./editor/commands";
import { downloadTydoraFile, publishNoteDocument } from "./editor/publishHelper";
import type { TocHeading } from "./utils/markdownMeta";
import { WikiLinkAutocomplete } from "@/wikilink/WikiLinkAutocomplete";
import { TagAutocomplete } from "@/tags/TagAutocomplete";

export default function Dashboard() {
  const { theme, setTheme } = useTheme();
  const layout = useSidebarLayout();
  const [mode, setMode] = useState<EditorMode>("wysiwym");
  const [rightTab, setRightTab] = useState<RightDrawerTab>("toc");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const [xhsOpen, setXhsOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [ac, setAc] = useState<{ kind: "wiki" | "tag"; query: string; x: number; y: number; from: number } | null>(null);

  const editorRef = useRef<WebEditorHandle | null>(null);
  const sourceRef = useRef<WebSourceHandle | null>(null);

  const toast = useCallback((text: string, type: ToastItem["type"] = "success") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, type }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3200);
  }, []);

  const store = useNoteStore({ onToast: toast });
  const notesRef = useRef(store.notes);
  notesRef.current = store.notes;
  const fr = useFindReplace({ md: store.md, mode, activeSlug: store.activeSlug, editorRef, sourceRef, onApplyMd: store.editMd });

  useEffect(() => { setCtxPos(null); }, [store.activeSlug, mode]);

  // Ctrl+/ 切换即时/源码模式
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setMode((m) => (m === "wysiwym" ? "source" : "wysiwym"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 双链与标签交互事件桥接
  useEffect(() => {
    const onWikiClick = (e: Event) => {
      const name = decodeURIComponent((e as CustomEvent).detail?.noteName ?? "");
      const target = notesRef.current.find((n) => n.title === name || n.slug === name || n.slug.endsWith(`/${name}`));
      if (target) void store.open(target.slug);
    };
    const onTagClick = (e: Event) => {
      setSelectedTag((e as CustomEvent).detail?.tag ?? null);
      setRightTab("meta");
      layout.setRightOpen(true);
    };
    const onAc = (kind: "wiki" | "tag") => (e: Event) => {
      const d = (e as CustomEvent).detail;
      setAc({ kind, query: d.query, x: d.screenPosition?.x ?? 0, y: d.screenPosition?.y ?? 0, from: d.editorPosition });
    };
    const onWikiAc = onAc("wiki");
    const onTagAc = onAc("tag");
    window.addEventListener("wiki-link-click", onWikiClick);
    window.addEventListener("tag-click", onTagClick);
    window.addEventListener("wiki-link-trigger", onWikiAc);
    window.addEventListener("tag-trigger", onTagAc);
    return () => {
      window.removeEventListener("wiki-link-click", onWikiClick);
      window.removeEventListener("tag-click", onTagClick);
      window.removeEventListener("wiki-link-trigger", onWikiAc);
      window.removeEventListener("tag-trigger", onTagAc);
    };
  }, [store.open, layout.setRightOpen]);

  const cmdCtx = useMemo<CommandContext>(() => ({
    mode,
    getEditor: () => editorRef.current?.getEditor() ?? null,
    getSource: () => sourceRef.current,
    onToast: toast,
  }), [mode, toast]);
  const handleUploadImage = useCallback((file: File) => uploadAndInsertImage(cmdCtx, file), [cmdCtx]);

  const handlePublish = async () => {
    if (!store.activeSlug || publishing) return;
    setPublishing(true);
    try {
      await publishNoteDocument({ slug: store.activeSlug, flushSave: store.flushSave });
      store.markPublished(store.activeSlug);
      toast(`《${store.title || store.activeSlug}》已发布`, "success");
    } catch (e) { toast(`发布失败：${(e as Error).message}`, "danger"); }
    finally { setPublishing(false); }
  };

  const handleJumpHeading = (h: TocHeading) => {
    if (mode === "source") sourceRef.current?.scrollToLine(h.line);
    else editorRef.current?.scrollToHeading(h.text, h.occurrence);
  };

  const handleAcSelect = (value: string) => {
    const ed = editorRef.current?.getEditor();
    if (ac && ed) {
      const text = ac.kind === "wiki" ? `[[${value}]]` : `#${value}`;
      ed.chain().focus().deleteRange({ from: ac.from, to: ed.state.selection.head }).insertContent(text).run();
    }
    setAc(null);
  };

  return (
    <div className="dash-shell h-full w-full max-w-full flex overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)] text-sm">
      <Sidebar
        notes={store.notes} activeSlug={store.activeSlug} open={layout.leftOpen} width={layout.leftWidth}
        pulling={layout.pulling} pullWidth={layout.pullWidth} theme={theme} onThemeChange={setTheme}
        onStartPull={layout.startPull("left")} onSelectNote={(slug) => void store.open(slug)}
        onCreateNote={() => { const s = (window.prompt("新文章 slug（可含中文或子目录）") || "").trim(); if (s) void store.createNote(s); }}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[var(--bg-primary)] relative">
        {layout.leftOpen ? <div className="edge-grab left" title="收起侧栏" onMouseDown={layout.startPull("left")} /> : <div className="edge-reveal left" title="展开侧栏" onMouseDown={layout.startPull("left")} />}
        {layout.rightOpen ? <div className="edge-grab right" title="收起抽屉" onMouseDown={layout.startPull("right")} /> : <div className="edge-reveal right" title="展开抽屉" onMouseDown={layout.startPull("right")} />}

        <HeaderBar
          leftOpen={layout.leftOpen} rightOpen={layout.rightOpen} mode={mode}
          saveStatus={store.saveStatus} lastSaved={store.lastSaved} readOnly={store.readOnly}
          hasActiveNote={!!store.activeSlug} publishing={publishing}
          onToggleLeft={layout.toggleLeft} onToggleRight={layout.toggleRight} onChangeMode={setMode}
          onPublish={() => void handlePublish()} onOpenXhs={() => setXhsOpen(true)}
          onExport={() => { downloadTydoraFile(store.activeSlug, store.title, store.md, store.created); toast("已导出 .tydora", "success"); }}
          onCopySource={() => void navigator.clipboard.writeText(store.md).then(() => toast("已复制源码", "info")).catch(() => toast("复制失败", "danger"))}
          onRequestDelete={() => setDelOpen(true)}
        />
        <FormatToolbar cmdCtx={cmdCtx} disabled={store.readOnly || !store.activeSlug} />

        {store.clientOutdated && (
          <div className="px-4 py-2 text-xs text-[var(--danger)] bg-[var(--danger)]/10 border-b border-[var(--danger)]/30 flex items-center justify-center gap-3 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>后台已部署新版本，已阻止旧页面写入以防数据覆写，请刷新页面后再编辑。</span>
            <button
              onClick={() => window.location.reload()}
              className="px-2.5 py-0.5 rounded bg-[var(--danger)] text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
            >
              <RefreshCw className="w-3 h-3" />
              <span>立即刷新</span>
            </button>
          </div>
        )}

        {!store.clientOutdated && store.conflictSlug === store.activeSlug && store.activeSlug && (
          <div className="px-4 py-2 text-xs text-[var(--accent)] bg-[var(--bg-secondary)] border-b border-[var(--border)] flex items-center justify-center gap-3 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>该文章已在其他标签页或服务端更新，已阻止自动保存覆写。</span>
            <button
              onClick={() => void store.reloadActiveNote()}
              className="px-2.5 py-0.5 rounded bg-[var(--accent)] text-[var(--bg-primary)] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
            >
              <RefreshCw className="w-3 h-3" />
              <span>重新加载最新版</span>
            </button>
          </div>
        )}

        {store.readOnly && (
          <div className="px-4 py-1.5 text-[11px] text-[var(--accent)] bg-[var(--bg-secondary)]/70 flex items-center justify-center gap-1.5 shrink-0">
            <Lock className="w-3 h-3" /><span>只读展示篇／他人草稿：可浏览，不可修改。</span>
          </div>
        )}

        {!store.activeSlug ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-tertiary)]">
            {store.loading ? "加载中..." : "暂无文章，点击左侧「新建」开始写作"}
          </div>
        ) : (
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            <div className="w-full max-w-[760px] mx-auto px-8 pt-7 pb-2 shrink-0">
              <input
                value={store.title} onChange={(e) => store.editTitle(e.target.value)} disabled={store.readOnly}
                placeholder="无标题文章"
                className="w-full bg-transparent border-0 outline-none text-[28px] sm:text-[32px] font-bold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] leading-tight disabled:opacity-75"
              />
            </div>
            <div className="flex-1 min-h-0 relative">
              {mode === "wysiwym" ? (
                <WebEditor ref={editorRef} key={store.activeSlug} value={store.md} onChange={store.editMd} editable={!store.readOnly} onUploadImage={handleUploadImage} onContextMenu={setCtxPos} />
              ) : (
                <div className="h-full max-w-[760px] mx-auto px-8 py-2">
                  <WebSourceEditor ref={sourceRef} key={`${store.activeSlug}:src`} value={store.md} onChange={store.editMd} readOnly={store.readOnly} onUploadImage={handleUploadImage} />
                </div>
              )}
            </div>
          </div>
        )}

        <FindReplaceBar open={fr.open} showReplace={fr.showReplace} query={fr.query} replace={fr.replace} matchCount={fr.matchCount} activeIndex={fr.idx} readOnly={store.readOnly} onQueryChange={fr.setQuery} onReplaceChange={fr.setReplace} onToggleReplace={fr.openReplace} onPrev={fr.prev} onNext={fr.next} onReplaceOne={fr.replaceOne} onReplaceAll={fr.replaceAll} onClose={fr.close} />
        {ac?.kind === "wiki" && <WikiLinkAutocomplete query={ac.query} position={{ x: ac.x, y: ac.y }} onSelect={handleAcSelect} onClose={() => setAc(null)} />}
        {ac?.kind === "tag" && <TagAutocomplete query={ac.query} position={{ x: ac.x, y: ac.y }} onSelect={handleAcSelect} onClose={() => setAc(null)} />}
        <WebContextMenu editor={editorRef.current?.getEditor() ?? null} position={ctxPos} onClose={() => setCtxPos(null)} onToast={toast} />
        <WebXhsPanel open={xhsOpen} onClose={() => setXhsOpen(false)} content={store.md} title={store.title} getContentElement={() => editorRef.current?.cloneDomForExport() ?? null} />
      </main>

      <RightDrawer open={layout.rightOpen} tab={rightTab} selectedTag={selectedTag} width={layout.rightWidth} pulling={layout.pulling} pullWidth={layout.pullWidth} notes={store.notes} activeSlug={store.activeSlug} currentNote={store.currentNote} title={store.title} md={store.md} readOnly={store.readOnly} onTabChange={setRightTab} onSelectTag={setSelectedTag} onStartPull={layout.startPull("right")} onJumpHeading={handleJumpHeading} onOpenNote={(slug) => void store.open(slug)} onHydrateIndexes={() => void store.hydrateUnindexedNotes()} />
      <DeleteModal open={delOpen} title={store.title || store.activeSlug} onCancel={() => setDelOpen(false)} onConfirm={() => { setDelOpen(false); void store.deleteActiveNote(); }} />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((x) => x.id !== id))} />
    </div>
  );
}
