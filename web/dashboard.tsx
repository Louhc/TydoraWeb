// Tydora Web Dashboard —— 极简三栏写作工作台（含全屏鉴权与画布内联新建）
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import { AlertTriangle, CloudUpload, FilePlus2, Lock, PenLine, RefreshCw, WifiOff } from "lucide-react";
import WebEditor, { type WebEditorHandle } from "./web-editor";
import WebSourceEditor, { type WebSourceHandle } from "./web-source-editor";
import WebContextMenu from "./web-context-menu";
import WebXhsPanel from "./web-xhs-panel";
import SlideExportDialog from "./features/slides/export/SlideExportDialog";
import type { Format } from "./features/slides/export/snapshot";
import DocumentExportDialog from "./features/export/DocumentExportDialog";
import type { DocumentExportFormat } from "./features/export/documentExport";
import "./editor-shell.css";
import LoginView from "./features/auth/LoginView";
import NewArticleView from "./features/composer/NewArticleView";
import PaperWorkspace from "./features/paper/PaperWorkspace";
import Sidebar from "./features/sidebar/Sidebar";
import HeaderBar from "./features/toolbar/HeaderBar";
import FormatToolbar from "./features/toolbar/FormatToolbar";
import TouchQuickBar from "./features/toolbar/TouchQuickBar";
import DemoNoticeBanner, { DEMO_NOTICE_STORAGE_KEY } from "./features/toolbar/DemoNoticeBanner";
import RightDrawer from "./features/inspector/RightDrawer";
import SettingsModal, { type SettingsTabId } from "./features/settings/SettingsModal";
import { DeleteModal, FindReplaceBar, ToastStack, type ToastItem } from "./features/overlays/Overlays";
import MathDialog, { type MathDialogState } from "./features/overlays/MathDialog";
import TableDialog, { type TableDialogState } from "./features/overlays/TableDialog";
import RubyDialog, { type RubyDialogState } from "./features/overlays/RubyDialog";
import LinkDialog, { type LinkDialogState } from "./features/overlays/LinkDialog";
import { useAuth } from "./state/useAuth";
import { useNoteStore } from "./state/useNoteStore";
import { useWorkbenchTitle } from "./state/useWorkbenchTitle";
import { useSettings, type AppSettings } from "./state/useSettings";
import { useSidebarLayout } from "./state/useSidebarLayout";
import { useTemplates } from "./state/useTemplates";
import { useTheme, type ThemeId } from "./state/useTheme";
import { useTypography } from "./state/useTypography";
import type { TypographyPanelProps } from "./features/settings/TypographyPanel";
import type { ThemeCustomizerProps } from "./features/settings/ThemeCustomizer";
import { useFindReplace } from "./state/useFindReplace";
import { BLOG_FRONTEND_URL, IS_DEMO, getNoteDisplayTitle, notesApi } from "./api/notesApi";
import type { CodeTheme } from "@/themes/codeThemes";
import {
  runInsertLink,
  runInsertRuby,
  uploadAndInsertImage,
  type CommandContext,
  type EditorMode,
  type ModeSyncAnchor,
} from "./editor/commands";
import { downloadTydoraFile, publishNoteDocument } from "./editor/publishHelper";
import type { TocHeading } from "./utils/markdownMeta";
import { WikiLinkAutocomplete } from "@/wikilink/WikiLinkAutocomplete";
import { TagIndexService } from "@/tags/TagIndexService";
import { parsePaperMeta, updatePaperMeta } from "@shared/paper-format";
import { extractLatexPreamble, extractRawFrontmatterBlock, parseFrontmatter } from "@shared/frontmatter-format";
import { parseLatexPreamble } from "@shared/latex-preamble";
import { findMathRangeAtOffset } from "@shared/latex-format";
import type { SlideSelectionSnapshot } from "@/Editor/extensions/slide-editor-model";

const subscribeTags = (cb: () => void) => TagIndexService.subscribe(cb);
const getTagsVersion = () => TagIndexService.getVersion();

export default function Dashboard() {
  const canSyncServerThemes = true;
  const canSyncServerTypography = !IS_DEMO;
  const themeState = useTheme({ canSyncServer: canSyncServerThemes });
  const typographyState = useTypography({ canSyncServer: canSyncServerTypography });
  const { theme, setTheme } = themeState;
  const { settings, updateSettings, resetSettings, resolvedCodeTheme } = useSettings(
    theme,
    themeState.activeTheme,
  );
  const auth = useAuth();

  if (auth.phase === "checking") {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center gap-3 bg-[var(--bg-primary)] text-[var(--text-tertiary)]">
        <PenLine className="w-5 h-5 text-[var(--accent)] animate-pulse" />
        <span className="text-xs">正在进入工作台...</span>
      </div>
    );
  }

  if (auth.phase === "unauthenticated") {
    return (
      <LoginView
        theme={theme}
        onThemeChange={setTheme}
        verifying={auth.verifying}
        error={auth.loginError}
        notice={auth.notice}
        onSubmit={auth.submitToken}
        onClearError={auth.clearError}
      />
    );
  }

  const themeManager: ThemeCustomizerProps = {
    savedTheme: themeState.savedTheme,
    workbench: themeState.workbench,
    frontend: themeState.frontend,
    customThemes: themeState.customThemes,
    previewTheme: themeState.previewTheme,
    canSyncServer: canSyncServerThemes,
    savingSiteThemes: themeState.savingSiteThemes,
    onPreviewTheme: themeState.setPreviewTheme,
    onCommitThemeSettings: themeState.commitThemeSettings,
  };

  const typographyManager: Omit<TypographyPanelProps, "isAdmin"> = {
    typography: typographyState.typography,
    saving: typographyState.savingTypography,
    onPreview: typographyState.setPreviewTypography,
    onSave: typographyState.saveTypography,
  };

  return (
    <Workspace
      theme={theme}
      themeManager={themeManager}
      typographyManager={typographyManager}
      showDayNightToggle={true}
      isLightScheme={themeState.workbenchScheme === "light"}
      onToggleDayNight={themeState.toggleDayNight}
      onThemeChange={setTheme}
      settings={settings}
      resolvedCodeTheme={resolvedCodeTheme}
      onUpdateSettings={updateSettings}
      onResetSettings={resetSettings}
      authRequired={auth.authRequired}
      onLogout={auth.logout}
    />
  );
}

interface WorkspaceProps {
  theme: ThemeId;
  themeManager: ThemeCustomizerProps;
  typographyManager: Omit<TypographyPanelProps, "isAdmin">;
  showDayNightToggle: boolean;
  isLightScheme: boolean;
  onToggleDayNight: () => void;
  onThemeChange: (next: ThemeId) => void;
  settings: AppSettings;
  resolvedCodeTheme: CodeTheme;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetSettings: () => void;
  authRequired: boolean;
  onLogout: () => void;
}

function Workspace({
  theme,
  themeManager,
  typographyManager,
  showDayNightToggle,
  isLightScheme,
  onToggleDayNight,
  onThemeChange,
  settings,
  resolvedCodeTheme,
  onUpdateSettings,
  onResetSettings,
  authRequired,
  onLogout,
}: WorkspaceProps) {
  const layout = useSidebarLayout();
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion, getTagsVersion);
  const existingTags = useMemo(() => {
    void tagVersion;
    return TagIndexService.getAllTags();
  }, [tagVersion]);
  const [mode, setMode] = useState<EditorMode>(() => settings.defaultMode);
  const { rightTab, setRightTab } = layout;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(authRequired);
  useEffect(() => {
    if (authRequired || settingsOpen) return;
    const controller = new AbortController();
    const refresh = async () => {
      const status = await notesApi.getAdminStatus(controller.signal).catch(() => null);
      if (!controller.signal.aborted) setIsAdmin(Boolean(status?.isAdmin));
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [authRequired, settingsOpen]);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>("general");

  const openSettings = useCallback(
    (tab: SettingsTabId = "general") => {
      if (layout.isMobile) layout.closeAll();
      setSettingsTab(tab);
      setSettingsOpen(true);
    },
    [layout.isMobile, layout.closeAll],
  );
  const [globalSearchQuery, setGlobalSearchQuery] = useState("");
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const [xhsOpen, setXhsOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<Format | null>(null);
  const [docExportFormat, setDocExportFormat] = useState<DocumentExportFormat | null>(null);
  const [pageRequest, setPageRequest] = useState(0);
  const restoreSource = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    slugs: string[];
    dirs: string[];
    heading: string;
    description: string;
  } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [composeDir, setComposeDir] = useState<string | null>(null);
  const [composeTitle, setComposeTitle] = useState("");
  const [demoNoticeDismissed, setDemoNoticeDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(DEMO_NOTICE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [ac, setAc] = useState<{ kind: "wiki"; query: string; x: number; y: number; from: number } | null>(null);
  const [mathDialog, setMathDialog] = useState<MathDialogState | null>(null);
  const mathDialogRef = useRef<MathDialogState | null>(null);
  mathDialogRef.current = mathDialog;
  const [tableDialog, setTableDialog] = useState<TableDialogState | null>(null);
  const [rubyDialog, setRubyDialog] = useState<RubyDialogState | null>(null);
  const rubyDialogRef = useRef<RubyDialogState | null>(null);
  rubyDialogRef.current = rubyDialog;
  const [linkDialog, setLinkDialog] = useState<LinkDialogState | null>(null);
  const linkDialogRef = useRef<LinkDialogState | null>(null);
  linkDialogRef.current = linkDialog;

  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [slideSelection, setSlideSelection] = useState<SlideSelectionSnapshot | null>(null);
  const editorRef = useRef<WebEditorHandle | null>(null);
  const sourceRef = useRef<WebSourceHandle | null>(null);
  const focusAfterCreateRef = useRef(false);
  const pendingJumpRef = useRef<{ slug: string; line?: number; query?: string } | null>(null);
  const pendingModeAnchorRef = useRef<ModeSyncAnchor | null>(null);

  const handleChangeMode = useCallback(
    (next: EditorMode) => {
      if (next === mode) return;
      const anchor =
        mode === "wysiwym"
          ? editorRef.current?.captureModeAnchor() ?? null
          : sourceRef.current?.captureModeAnchor() ?? null;
      pendingModeAnchorRef.current = anchor;
      setMode(next);
    },
    [mode],
  );

  const toast = useCallback((text: string, type: ToastItem["type"] = "success") => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, type }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 3200);
  }, []);

  const store = useNoteStore({
    autoSave: settings.autoSave,
    onToast: toast,
    onBeforeSwitch: () => {
      editorRef.current?.abortPendingImages();
    },
  });
  const [unlockPass, setUnlockPass] = useState("");
  const [unlockError, setUnlockError] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);

  useEffect(() => {
    setUnlockPass("");
    setUnlockError("");
    setUnlockBusy(false);
  }, [store.activeSlug, store.locked]);

  const handleUnlockNoteSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!unlockPass || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError("");
    try {
      const res = await store.unlockActiveNote(unlockPass);
      if (res.ok) {
        setUnlockPass("");
      } else {
        setUnlockError(res.error || "密码错误，请重试");
      }
    } finally {
      setUnlockBusy(false);
    }
  };

  const unlockCurrentNote = async () => {
    if (!isAdmin || unlocking || !store.currentNote?.protected) return { ok: false };
    setUnlocking(true);
    try {
      return await store.unlockNoteProtection(store.activeSlug);
    } finally {
      setUnlocking(false);
    }
  };
  const templates = useTemplates({ onToast: toast });
  const notesRef = useRef(store.notes);
  notesRef.current = store.notes;
  const fr = useFindReplace({ md: store.md, mode, activeSlug: store.activeSlug, editorRef, sourceRef, onApplyMd: store.editMd });

  const handleSaveNow = useCallback(async () => {
    if (!store.activeSlug || store.readOnly) return;
    const saved = await store.flushSave();
    if (!saved) toast("保存失败，请点击顶部状态重试", "danger");
  }, [store.activeSlug, store.readOnly, store.flushSave, toast]);

  const creating = composeDir !== null;
  useWorkbenchTitle(store.activeSlug, creating);
  const paperMeta = useMemo(() => parsePaperMeta(store.md), [store.md]);
  const latestMdRef = useRef(store.md);
  latestMdRef.current = store.md;
  const handleUploadPaperPdf = useCallback(async (file: File) => {
    if (!store.activeSlug || store.readOnly) return;
    try {
      const uploaded = await notesApi.uploadPaperPdf(store.activeSlug, file);
      store.editMd(updatePaperMeta(latestMdRef.current, {
        pdfUrl: uploaded.url,
        pdfHash: uploaded.pdfHash,
        pageCount: null,
        readingProgress: { pageIndex: 0, offsetRatio: 0 },
      }));
      toast("PDF 已保存到 Assets；旧版 PDF 资产保留，旧引用会按哈希校验。", "success");
    } catch (error) {
      toast(`PDF 上传失败：${(error as Error).message}`, "danger");
    }
  }, [store.activeSlug, store.editMd, store.readOnly, toast]);
  const isSlides = useMemo(() => parseFrontmatter(store.md).kind === "slides", [store.md]);
  const handleUpdateFrontmatter = useCallback((nextRaw: string) => {
    if (store.readOnly || store.locked) return;
    const extracted = extractRawFrontmatterBlock(store.md);
    if (!extracted || nextRaw === extracted.raw) return;
    store.editMd(nextRaw + extracted.rest);
  }, [store.editMd, store.locked, store.md, store.readOnly]);
  const mathMacros = useMemo(() => {
    const preamble = extractLatexPreamble(store.md);
    return preamble ? parseLatexPreamble(preamble).macros : undefined;
  }, [store.md]);

  useEffect(() => {
    setCtxPos(null);
    setAc(null);
    setMathDialog(null);
    setTableDialog(null);
    setRubyDialog(null);
    setLinkDialog(null);
    setSlideSelection(null);
  }, [store.activeSlug, mode, creating]);

  useEffect(() => {
    setExportFormat(null);
    setDocExportFormat(null);
    setXhsOpen(false);
    restoreSource.current = false;
  }, [store.activeSlug, creating]);

  // WikiLink 自动补全打开期间实时追踪光标前文本：删除 [[ / 移走光标时收起，继续输入时同步 query
  useEffect(() => {
    if (!ac) return;
    const ed = editorRef.current?.getEditor();
    if (!ed || ed.isDestroyed) return;

    const syncAutocomplete = () => {
      if (ed.isDestroyed || !ed.state.selection.empty) {
        setAc(null);
        return;
      }
      const { selection } = ed.state;
      const $from = selection.$from;
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\n", "\0");
      const m = textBefore.match(/(?:\[\[([^\]]*)|【【([^】]*))$/);
      if (!m) {
        setAc(null);
        return;
      }
      const nextQuery = m[1] ?? m[2] ?? "";
      const nextFrom = selection.head - m[0].length;
      if (nextQuery !== ac.query || nextFrom !== ac.from) {
        setAc((prev) =>
          prev ? { ...prev, query: nextQuery, from: nextFrom } : prev,
        );
      }
    };

    ed.on("update", syncAutocomplete);
    ed.on("selectionUpdate", syncAutocomplete);
    return () => {
      ed.off("update", syncAutocomplete);
      ed.off("selectionUpdate", syncAutocomplete);
    };
  }, [ac]);

  // 新建文章完成后，下一帧自动聚焦正文编辑器实现无缝写作
  useEffect(() => {
    if (creating || !store.activeSlug || !focusAfterCreateRef.current) return;
    focusAfterCreateRef.current = false;
    const timer = window.setTimeout(() => {
      if (mode === "source") sourceRef.current?.focus();
      else editorRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [creating, store.activeSlug, mode]);

  // 切换即时/源码模式后，恢复之前记录的光标与视口锚点
  useEffect(() => {
    if (creating || !store.activeSlug) return;
    const anchor = pendingModeAnchorRef.current;
    if (!anchor) return;
    pendingModeAnchorRef.current = null;
    if (mode === "source") {
      sourceRef.current?.restoreModeAnchor(anchor);
    } else {
      editorRef.current?.restoreModeAnchor(anchor);
    }
  }, [mode, creating, store.activeSlug]);

  // 全局工作台快捷键：Ctrl+/ 切模式、Ctrl+Shift+F 全局搜索、Ctrl+, 打开设置、Ctrl+S 手动保存
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (exportFormat || docExportFormat || xhsOpen) return;
      if (isSlides && !creating && store.activeSlug && !e.isComposing && !e.altKey && !e.shiftKey &&
          (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "e" && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        setExportFormat("pdf");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ",") {
        e.preventDefault();
        setSettingsOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveNow();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "/") {
        e.preventDefault();
        handleChangeMode(mode === "wysiwym" ? "source" : "wysiwym");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "m") {
        if (mode === "source" && !creating && store.activeSlug && !store.readOnly && !settingsOpen &&
            !document.querySelector('[role="dialog"], dialog[open]')) {
          const active = document.activeElement;
          const inPlainInput =
            active instanceof HTMLElement &&
            (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
          if (!inPlainInput) {
            e.preventDefault();
            const cursor = sourceRef.current?.cursor() ?? 0;
            const hit = findMathRangeAtOffset(store.md, cursor);
            if (hit) {
              setMathDialog({
                latex: hit.latex,
                block: hit.block,
                pos: null,
                sourceReplace: { from: hit.from, to: hit.to },
              });
            } else {
              setMathDialog({ latex: "", block: true, pos: null });
            }
            return;
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setRightTab("search");
        layout.setRightOpen(true);
        setSearchFocusTrigger((n) => n + 1);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        const active = document.activeElement;
        const inDashboardField = active instanceof HTMLElement &&
          Boolean(active.closest(".fm-dashboard-wrapper")) &&
          (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
        if (inDashboardField) return;
        if (!creating && store.activeSlug && !store.readOnly) {
          e.preventDefault();
          runInsertLink({
            mode,
            getEditor: () => editorRef.current?.getEditor() ?? null,
            getSource: () => sourceRef.current,
            onToast: toast,
          });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [layout.setRightOpen, setRightTab, mode, handleChangeMode, handleSaveNow, creating, store.activeSlug, store.md, store.readOnly, toast, isSlides, exportFormat, docExportFormat, xhsOpen, settingsOpen]);

  // Ruby 快捷键（Ctrl+G）：在捕获阶段拦截，优先级高于浏览器默认「查找下一个」快捷键
  useEffect(() => {
    const onRubyShortcut = (e: KeyboardEvent) => {
      if (e.isComposing || e.altKey || e.shiftKey) return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "g") return;
      if (exportFormat || docExportFormat || xhsOpen || settingsOpen) return;
      if (document.querySelector('[role="dialog"], dialog[open]')) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      const inPlainInput =
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
      if (inPlainInput) return;
      if (!creating && store.activeSlug && !store.readOnly) {
        e.preventDefault();
        e.stopPropagation();
        runInsertRuby({
          mode,
          getEditor: () => editorRef.current?.getEditor() ?? null,
          getSource: () => sourceRef.current,
          onToast: toast,
        });
      }
    };
    window.addEventListener("keydown", onRubyShortcut, true);
    return () => window.removeEventListener("keydown", onRubyShortcut, true);
  }, [mode, creating, store.activeSlug, store.readOnly, toast, exportFormat, docExportFormat, xhsOpen, settingsOpen]);

  useEffect(() => {
    if (!layout.isMobile || (!layout.leftOpen && !layout.rightOpen)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) layout.closeAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [layout.isMobile, layout.leftOpen, layout.rightOpen, layout.closeAll]);

  // 全局搜索跳转：目标文档加载就绪后应用折叠高亮或滚到目标行
  useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || creating || store.activeSlug !== pending.slug) return;
    pendingJumpRef.current = null;
    const timer = window.setTimeout(() => {
      if (mode === "source") {
        if (pending.line) sourceRef.current?.scrollToLine(pending.line);
      } else if (pending.query) {
        editorRef.current?.setSearchHighlight(pending.query, true);
        requestAnimationFrame(() => editorRef.current?.scrollToFirstSearchHighlight());
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [creating, store.activeSlug, store.md, mode]);

  // 双链与编辑器对话框事件桥接
  useEffect(() => {
    const onWikiClick = (e: Event) => {
      const rawName = String((e as CustomEvent).detail?.noteName ?? "");
      let name = rawName;
      try {
        name = decodeURIComponent(rawName);
      } catch {
        /* keep raw */
      }
      const cleanName = name.trim();
      if (!cleanName) return;
      const target = notesRef.current.find(
        (n) => getNoteDisplayTitle(n) === cleanName || n.slug === cleanName || n.slug.endsWith(`/${cleanName}`),
      );
      if (target) {
        setComposeDir(null);
        setComposeTitle("");
        void store.open(target.slug);
        return;
      }
      // 目标笔记不存在：切入新建文章视图并预填目标名称（支持 子目录/名称）
      const normalized = cleanName.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const slashIdx = normalized.lastIndexOf("/");
      const nextDir = slashIdx >= 0 ? normalized.slice(0, slashIdx) : "";
      const nextTitle = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
      void store.flushSave();
      setComposeTitle(nextTitle);
      setComposeDir(nextDir);
      if (layout.isMobile) layout.closeAll();
    };
    const onWikiAc = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setAc({ kind: "wiki", query: d.query, x: d.screenPosition?.x ?? 0, y: d.screenPosition?.y ?? 0, from: d.editorPosition });
    };
    window.addEventListener("wiki-link-click", onWikiClick);
    window.addEventListener("wiki-link-trigger", onWikiAc);
    const onMathOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setMathDialog({
        latex: typeof d?.latex === "string" ? d.latex : "",
        block: d?.block !== false,
        pos: null,
        replace:
          typeof d?.replaceFrom === "number" && typeof d?.replaceTo === "number"
            ? { from: d.replaceFrom, to: d.replaceTo }
            : undefined,
      });
    };
    const onTableOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setTableDialog({
        rows: typeof d?.rows === "number" ? d.rows : 3,
        cols: typeof d?.cols === "number" ? d.cols : 3,
        withHeaderRow: d?.withHeaderRow !== false,
      });
    };
    const onRubyOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setRubyDialog({
        base: typeof d?.base === "string" ? d.base : "",
        rt: typeof d?.rt === "string" ? d.rt : "",
        pos: typeof d?.pos === "number" ? d.pos : null,
        selection:
          d?.selection && typeof d.selection.from === "number" && typeof d.selection.to === "number"
            ? { from: d.selection.from, to: d.selection.to }
            : undefined,
      });
    };
    const onLinkOpen = (e: Event) => {
      const d = (e as CustomEvent).detail;
      setLinkDialog({
        text: typeof d?.text === "string" ? d.text : "",
        href: typeof d?.href === "string" ? d.href : "",
        range:
          d?.range && typeof d.range.from === "number" && typeof d.range.to === "number"
            ? { from: d.range.from, to: d.range.to }
            : undefined,
        isEdit: Boolean(d?.isEdit),
      });
    };
    window.addEventListener("math-dialog-open", onMathOpen);
    window.addEventListener("table-dialog-open", onTableOpen);
    window.addEventListener("ruby-dialog-open", onRubyOpen);
    window.addEventListener("link-dialog-open", onLinkOpen);
    return () => {
      window.removeEventListener("wiki-link-click", onWikiClick);
      window.removeEventListener("wiki-link-trigger", onWikiAc);
      window.removeEventListener("math-dialog-open", onMathOpen);
      window.removeEventListener("table-dialog-open", onTableOpen);
      window.removeEventListener("ruby-dialog-open", onRubyOpen);
      window.removeEventListener("link-dialog-open", onLinkOpen);
    };
  }, [store.open, store.flushSave, layout.isMobile, layout.closeAll]);

  const handleMathClick = useCallback((info: { latex: string; block: boolean; pos: number }) => {
    setMathDialog({
      latex: info.latex,
      block: info.block,
      pos: info.pos,
    });
  }, []);

  const handleMathConfirm = useCallback(
    (latex: string, block: boolean) => {
      const dialog = mathDialogRef.current;
      if (!dialog) return;
      if (mode === "source") {
        if (dialog.sourceReplace) {
          const out = block
            ? latex.includes("\n")
              ? `$$\n${latex}\n$$`
              : `$$${latex}$$`
            : `$${latex}$`;
          sourceRef.current?.replaceRange(dialog.sourceReplace.from, dialog.sourceReplace.to, out);
        } else {
          sourceRef.current?.insert(block ? `$$\n${latex}\n$$` : `$${latex}$`);
        }
        setMathDialog(null);
        sourceRef.current?.focus();
        return;
      }
      const ed = editorRef.current?.getEditor();
      if (!ed || ed.isDestroyed) {
        setMathDialog(null);
        return;
      }
      if (dialog.pos != null) {
        const node = ed.state.doc.nodeAt(dialog.pos);
        if (node) {
          if (node.type.name === "blockMath") {
            (ed.chain().focus() as any).updateBlockMath({ latex, pos: dialog.pos }).run();
          } else if (node.type.name === "inlineMath") {
            (ed.chain().focus() as any).updateInlineMath({ latex, pos: dialog.pos }).run();
          }
        }
      } else if (dialog.replace) {
        const { from, to } = dialog.replace;
        if (block) {
          (ed.chain().focus() as any).replaceRangeWithBlockMath({ from, to, latex }).run();
        } else {
          ed.chain()
            .focus()
            .deleteRange({ from, to })
            .command(({ tr }) => {
              tr.insert(from, ed.schema.nodes.inlineMath.create({ latex }));
              return true;
            })
            .run();
        }
      } else {
        const from = ed.state.selection.from;
        if (block) {
          (ed.chain().focus() as any).insertBlockMath({ latex, pos: from }).run();
        } else {
          (ed.chain().focus() as any).insertInlineMath({ latex, pos: from }).run();
        }
      }
      setMathDialog(null);
      ed.commands.focus();
    },
    [mode],
  );

  const handleMathDelete = useCallback(() => {
    const dialog = mathDialogRef.current;
    if (mode === "source" && dialog?.sourceReplace) {
      sourceRef.current?.replaceRange(dialog.sourceReplace.from, dialog.sourceReplace.to, "");
      setMathDialog(null);
      sourceRef.current?.focus();
      return;
    }
    const ed = editorRef.current?.getEditor();
    if (dialog?.pos != null && ed && !ed.isDestroyed) {
      const node = ed.state.doc.nodeAt(dialog.pos);
      if (node) {
        ed.chain()
          .focus()
          .deleteRange({ from: dialog.pos, to: dialog.pos + node.nodeSize })
          .run();
      }
    }
    setMathDialog(null);
    ed?.commands.focus();
  }, [mode]);

  const handleMathCancel = useCallback(() => {
    setMathDialog(null);
    if (mode === "source") sourceRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode]);

  const handleTableConfirm = useCallback(
    (rows: number, cols: number, withHeaderRow: boolean) => {
      if (mode === "source") {
        const header = `| ${Array.from({ length: cols }, (_, i) => (withHeaderRow ? `列 ${i + 1}` : " ")).join(" | ")} |`;
        const divider = `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`;
        const bodyCount = withHeaderRow ? Math.max(1, rows - 1) : Math.max(1, rows);
        const bodyRows = Array.from(
          { length: bodyCount },
          () => `| ${Array.from({ length: cols }, () => " ").join(" | ")} |`,
        );
        sourceRef.current?.insert(`\n${[header, divider, ...bodyRows].join("\n")}\n`);
        setTableDialog(null);
        sourceRef.current?.focus();
        return;
      }
      const ed = editorRef.current?.getEditor();
      if (ed && !ed.isDestroyed) {
        ed.chain().focus().insertTable({ rows, cols, withHeaderRow }).run();
      }
      setTableDialog(null);
      ed?.commands.focus();
    },
    [mode],
  );

  const handleTableCancel = useCallback(() => {
    setTableDialog(null);
    if (mode === "source") sourceRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode]);

  const handleRubyClick = useCallback((info: { base: string; rt: string; pos: number }) => {
    setRubyDialog({
      base: info.base,
      rt: info.rt,
      pos: info.pos,
    });
  }, []);

  const handleRubyConfirm = useCallback(
    (base: string, rt: string) => {
      const dialog = rubyDialogRef.current;
      if (!dialog) return;
      if (mode === "source") {
        const literal = `{{Ruby|${base}|${rt}}}`;
        if (dialog.selection) {
          sourceRef.current?.replaceRange(dialog.selection.from, dialog.selection.to, literal);
        } else {
          sourceRef.current?.insert(literal);
        }
        setRubyDialog(null);
        sourceRef.current?.focus();
        return;
      }
      const ed = editorRef.current?.getEditor();
      if (!ed || ed.isDestroyed) {
        setRubyDialog(null);
        return;
      }
      const rubyType = ed.schema.nodes.ruby;
      if (!rubyType) {
        setRubyDialog(null);
        return;
      }

      if (dialog.pos != null) {
        const node = ed.state.doc.nodeAt(dialog.pos);
        if (node && node.type === rubyType) {
          const updated = rubyType.create({ rt }, ed.schema.text(base), node.marks);
          const tr = ed.state.tr.replaceWith(dialog.pos, dialog.pos + node.nodeSize, updated);
          ed.view.dispatch(tr);
        }
      } else {
        const from = dialog.selection?.from ?? ed.state.selection.from;
        const to = dialog.selection?.to ?? ed.state.selection.to;
        const safeFrom = Math.max(0, Math.min(from, ed.state.doc.content.size));
        const safeTo = Math.max(safeFrom, Math.min(to, ed.state.doc.content.size));
        const probePos = safeFrom < safeTo ? Math.min(safeFrom + 1, ed.state.doc.content.size) : safeFrom;
        const outerMarks = ed.state.doc
          .resolve(probePos)
          .marks()
          .filter((m) => m.type.name !== "code");
        const rubyNode = rubyType.create({ rt }, ed.schema.text(base), outerMarks);
        const tr = ed.state.tr.replaceWith(safeFrom, safeTo, rubyNode);
        ed.view.dispatch(tr);
      }
      setRubyDialog(null);
      ed.commands.focus();
    },
    [mode],
  );

  const handleRubyDelete = useCallback(() => {
    const dialog = rubyDialogRef.current;
    const ed = editorRef.current?.getEditor();
    if (dialog?.pos != null && ed && !ed.isDestroyed) {
      const node = ed.state.doc.nodeAt(dialog.pos);
      if (node && node.type.name === "ruby") {
        const plain = node.textContent;
        const tr = plain
          ? ed.state.tr.replaceWith(dialog.pos, dialog.pos + node.nodeSize, ed.schema.text(plain, node.marks))
          : ed.state.tr.delete(dialog.pos, dialog.pos + node.nodeSize);
        ed.view.dispatch(tr);
      }
    }
    setRubyDialog(null);
    ed?.commands.focus();
  }, []);

  const handleRubyCancel = useCallback(() => {
    setRubyDialog(null);
    if (mode === "source") sourceRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode]);

  const handleLinkClick = useCallback((info: { text: string; href: string; from: number; to: number }) => {
    setLinkDialog({
      text: info.text,
      href: info.href,
      range: { from: info.from, to: info.to },
      isEdit: true,
    });
  }, []);

  const handleLinkConfirm = useCallback(
    (text: string, href: string) => {
      const dialog = linkDialogRef.current;
      if (!dialog) return;
      if (mode === "source") {
        const mdLink = `[${text}](${href})`;
        if (dialog.range) {
          sourceRef.current?.replaceRange(dialog.range.from, dialog.range.to, mdLink);
        } else {
          sourceRef.current?.insert(mdLink);
        }
        setLinkDialog(null);
        sourceRef.current?.focus();
        return;
      }
      const ed = editorRef.current?.getEditor();
      if (!ed || ed.isDestroyed) {
        setLinkDialog(null);
        return;
      }
      const linkMark = ed.schema.marks.link;
      if (!linkMark) {
        setLinkDialog(null);
        return;
      }
      const from = dialog.range?.from ?? ed.state.selection.from;
      const to = dialog.range?.to ?? ed.state.selection.to;
      const doc = ed.state.doc;
      let safeFrom = Math.max(0, Math.min(from, doc.content.size));
      let safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));

      // A selection ending exactly before a following block resolves at the document
      // level. Replacing that range with a text node can downgrade the following H2.
      const $from = doc.resolve(safeFrom);
      const $to = doc.resolve(safeTo);
      if ($to.parent.type.name === "doc" && $to.nodeBefore?.isTextblock && safeTo > safeFrom) {
        safeTo -= 1;
      }
      if ($from.parent.type.name === "doc" && $from.nodeAfter?.isTextblock && safeTo > safeFrom) {
        safeFrom += 1;
      }

      const currentText = doc.textBetween(safeFrom, safeTo, "");
      const tr = ed.state.tr;
      if (text === currentText) {
        // Adding a mark does not rebuild the block boundary, unlike replaceWith.
        tr.addMark(safeFrom, safeTo, linkMark.create({ href }));
      } else {
        const probePos = safeFrom < safeTo ? Math.min(safeFrom + 1, doc.content.size) : safeFrom;
        const keptMarks = doc
          .resolve(probePos)
          .marks()
          .filter((m) => m.type !== linkMark);
        const nextNode = ed.schema.text(text, [...keptMarks, linkMark.create({ href })]);
        tr.replaceWith(safeFrom, safeTo, nextNode);
      }
      ed.view.dispatch(tr);
      setLinkDialog(null);
      ed.commands.focus();
    },
    [mode],
  );

  const handleLinkRemove = useCallback(() => {
    const dialog = linkDialogRef.current;
    const ed = editorRef.current?.getEditor();
    if (dialog?.range && ed && !ed.isDestroyed && ed.schema.marks.link) {
      const safeFrom = Math.max(0, Math.min(dialog.range.from, ed.state.doc.content.size));
      const safeTo = Math.max(safeFrom, Math.min(dialog.range.to, ed.state.doc.content.size));
      const tr = ed.state.tr.removeMark(safeFrom, safeTo, ed.schema.marks.link);
      ed.view.dispatch(tr);
    }
    setLinkDialog(null);
    ed?.commands.focus();
  }, []);

  const handleLinkCancel = useCallback(() => {
    setLinkDialog(null);
    if (mode === "source") sourceRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode]);

  const cmdCtx = useMemo<CommandContext>(() => ({
    mode,
    getEditor: () => editorRef.current?.getEditor() ?? null,
    getSource: () => sourceRef.current,
    onToast: toast,
  }), [mode, toast]);
  const handleUploadImage = useCallback((file: File) => uploadAndInsertImage(cmdCtx, file), [cmdCtx]);

  const handleOpenCreate = useCallback((initialDir = "") => {
    editorRef.current?.abortPendingImages();
    void store.flushSave();
    setComposeTitle("");
    setComposeDir(initialDir);
    if (layout.isMobile) layout.closeAll();
  }, [store.flushSave, layout.isMobile, layout.closeAll]);

  const handleSelectNote = useCallback((slug: string) => {
    setComposeDir(null);
    void store.open(slug);
    if (layout.isMobile) layout.closeAll();
  }, [store.open, layout.isMobile, layout.closeAll]);

  const handleClearGlobalSearchHighlight = useCallback(() => {
    editorRef.current?.clearSearchHighlight();
  }, []);

  const handleSelectSearchResult = useCallback(
    (slug: string, line?: number, highlightQuery?: string) => {
      setComposeDir(null);
      if (layout.isMobile) layout.closeAll();
      if (slug === store.activeSlug && !creating) {
        if (mode === "source") {
          if (line) sourceRef.current?.scrollToLine(line);
        } else if (highlightQuery) {
          editorRef.current?.setSearchHighlight(highlightQuery, true);
          requestAnimationFrame(() => editorRef.current?.scrollToFirstSearchHighlight());
        }
        return;
      }
      pendingJumpRef.current = { slug, line, query: highlightQuery };
      void store.open(slug);
    },
    [creating, mode, store.activeSlug, store.open, layout.isMobile, layout.closeAll],
  );

  const handleCreateSubmit = useCallback(async (payload: {
    slug: string;
    title: string;
    initialMd: string;
    docType: "normal" | "paper" | "slides";
    pdfFile: File | null;
    paperImport: { source: "iacr" | "arxiv"; id: string } | null;
  }) => {
    const ok = await store.createNote(payload.slug, {
      title: payload.title,
      initialMd: payload.initialMd,
    });
    if (ok) {
      focusAfterCreateRef.current = true;
      setComposeDir(null);
    }
    if (ok && payload.docType === "paper" && (payload.pdfFile || payload.paperImport)) {
      const isRemote = !payload.pdfFile && Boolean(payload.paperImport);
      try {
        const uploaded = payload.pdfFile
          ? await notesApi.uploadPaperPdf(payload.slug, payload.pdfFile)
          : await notesApi.importPaperPdf(
              payload.slug,
              payload.paperImport!.source,
              payload.paperImport!.id,
            );
        store.editMd(updatePaperMeta(payload.initialMd, {
          pdfUrl: uploaded.url,
          pdfHash: uploaded.pdfHash,
          pageCount: null,
          readingProgress: { pageIndex: 0, offsetRatio: 0 },
        }));
        const saved = await store.flushSave(payload.slug);
        if (saved) toast(isRemote ? "论文 PDF 已自动下载并关联" : "PDF 已上传并关联到论文笔记", "success");
        else toast(isRemote ? "PDF 已导入，但论文信息尚未保存，请稍后重试" : "PDF 已上传，但论文信息尚未保存，请稍后重试", "danger");
      } catch (error) {
        toast(
          isRemote
            ? `论文笔记已创建，但自动下载 PDF 失败：${(error as Error).message}`
            : `论文笔记已创建，但 PDF 上传失败：${(error as Error).message}`,
          "danger",
        );
      }
    }
    return ok;
  }, [store.createNote, store.editMd, store.flushSave, toast]);

  const handleLogout = useCallback(async () => {
    await store.flushSave();
    onLogout();
  }, [store.flushSave, onLogout]);

  const handlePublish = async () => {
    if (!store.activeSlug || publishing) return;
    setPublishing(true);
    try {
      const res = await publishNoteDocument({ slug: store.activeSlug, flushSave: store.flushSave });
      store.markPublished(store.activeSlug);
      toast(`《${store.displayTitle}》已发布`, "success");
      const targetUrl = res.url || BLOG_FRONTEND_URL;
      window.location.assign(targetUrl);
    } catch (e) {
      toast(`发布失败：${(e as Error).message}`, "danger");
    } finally {
      setPublishing(false);
    }
  };

  const handleJumpHeading = (h: TocHeading) => {
    if (creating) return;
    if (layout.isMobile) layout.closeAll();
    if (mode === "source") sourceRef.current?.scrollToLine(h.line);
    else editorRef.current?.scrollToHeading(h.text, h.occurrence, isSlides);
  };

  const handleJumpSlide = (pageIndex: number, line: number) => {
    if (creating) return;
    if (layout.isMobile) layout.closeAll();
    if (mode === "source") sourceRef.current?.scrollToLine(line);
    else editorRef.current?.scrollToSlide(pageIndex);
  };

  const handleOpenSlideInspector = useCallback((pageIndex: number) => {
    editorRef.current?.scrollToSlide(pageIndex);
    setPageRequest(n => n + 1);
    setRightTab("meta");
    layout.setRightOpen(true);
  }, [layout.setRightOpen, setRightTab]);

  const handleInsertSlide = useCallback(() => {
    const editor = editorRef.current?.getEditor();
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    editor.chain().focus().setHorizontalRule().run();
  }, []);

  const handleAcSelect = (value: string) => {
    const ed = editorRef.current?.getEditor();
    if (ac && ed) {
      ed.chain()
        .focus()
        .deleteRange({ from: ac.from, to: ed.state.selection.head })
        .insertContent(`[[${value}]]`)
        .run();
    }
    setAc(null);
  };

  const requestDeleteSelection = useCallback(
    ({ slugs, dirs }: { slugs: string[]; dirs: string[] }) => {
      // 去重并过滤已被所选父目录覆盖的子目录与文章
      const cleanDirs = [...new Set(dirs.filter(Boolean))].sort((a, b) => a.length - b.length);
      const topDirs: string[] = [];
      for (const d of cleanDirs) {
        if (!topDirs.some((p) => d.startsWith(`${p}/`))) topDirs.push(d);
      }
      const cleanSlugs = [...new Set(slugs.filter(Boolean))].filter(
        (s) => !topDirs.some((d) => s.startsWith(`${d}/`)),
      );
      if (topDirs.length === 0 && cleanSlugs.length === 0) return;

      if (topDirs.length === 0 && cleanSlugs.length === 1) {
        const target = notesRef.current.find((n) => n.slug === cleanSlugs[0]);
        const label = target ? getNoteDisplayTitle(target) : cleanSlugs[0];
        setDeleteTarget({
          slugs: cleanSlugs,
          dirs: [],
          heading: "删除文章",
          description: `确认删除《${label}》？服务器 .tydora 源文件与已发布的静态页面将一并移除。`,
        });
        return;
      }

      if (topDirs.length === 1 && cleanSlugs.length === 0) {
        const dirPath = topDirs[0];
        const noteCount = notesRef.current.filter((n) => n.slug.startsWith(`${dirPath}/`)).length;
        setDeleteTarget({
          slugs: [],
          dirs: topDirs,
          heading: noteCount > 0 ? "删除文件夹" : "删除空文件夹",
          description:
            noteCount > 0
              ? `确认删除文件夹「${dirPath}」及其内的 ${noteCount} 篇文章？源文件与已发布静态页面将一并移除。`
              : `确认删除空文件夹「${dirPath}」？`,
        });
        return;
      }

      if (topDirs.length === 0) {
        setDeleteTarget({
          slugs: cleanSlugs,
          dirs: [],
          heading: `批量删除 ${cleanSlugs.length} 篇文章`,
          description: `确认删除选中的 ${cleanSlugs.length} 篇文章？对应的 .tydora 源文件与已发布静态页面将一并移除。`,
        });
        return;
      }

      const folderNoteCount = notesRef.current.filter((n) =>
        topDirs.some((d) => n.slug.startsWith(`${d}/`)),
      ).length;
      const totalItems = topDirs.length + cleanSlugs.length;
      const totalNotes = folderNoteCount + cleanSlugs.length;
      setDeleteTarget({
        slugs: cleanSlugs,
        dirs: topDirs,
        heading: `批量删除 ${totalItems} 个项目`,
        description: `确认删除选中的 ${topDirs.length} 个文件夹与 ${cleanSlugs.length} 篇文章（共涉及 ${totalNotes} 篇文章）？源文件与已发布静态页面将一并移除。`,
      });
    },
    [],
  );

  const confirmDelete = useCallback(async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    for (const dirPath of target.dirs) {
      await store.deleteFolder(dirPath);
    }
    if (target.slugs.length > 0) {
      await store.deleteNotes(target.slugs);
    }
  }, [deleteTarget, store.deleteFolder, store.deleteNotes]);

  const editorContent = mode === "wysiwym" ? (
    <WebEditor
      ref={editorRef}
      key={store.activeSlug}
      value={store.md}
      onChange={store.editMd}
      editable={!store.readOnly}
      showLineNumbers={settings.irLineNumbers}
      typewriterMode={settings.typewriterMode}
      existingNotes={store.notes}
      onUploadImage={handleUploadImage}
      onContextMenu={setCtxPos}
      onMathClick={handleMathClick}
      onRubyClick={handleRubyClick}
      onLinkClick={handleLinkClick}
      onEditorReady={setActiveEditor}
      onSwitchToSource={() => handleChangeMode("source")}
      onOpenSlideInspector={handleOpenSlideInspector}
      onSlideSelectionChange={setSlideSelection}
    />
  ) : (
    <div
      className="h-full mx-auto px-4 py-4 sm:px-8 sm:py-6"
      style={{ maxWidth: paperMeta ? "none" : "var(--editor-max-width, 760px)" }}
    >
      <WebSourceEditor
        ref={sourceRef}
        key={`${store.activeSlug}:src`}
        value={store.md}
        onChange={store.editMd}
        readOnly={store.readOnly}
        showLineNumbers={settings.sourceLineNumbers}
        typewriterMode={settings.typewriterMode}
        onUploadImage={handleUploadImage}
      />
    </div>
  );

  return (
    <div className="dash-shell h-full w-full max-w-full flex overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)] text-sm relative">
      {layout.isMobile && (layout.leftOpen || layout.rightOpen) && (
        <div
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] transition-opacity"
          onClick={layout.closeAll}
          aria-hidden
        />
      )}

      <Sidebar
        notes={store.notes} folders={store.folders} activeSlug={store.activeSlug} creating={creating}
        open={layout.leftOpen} isMobile={layout.isMobile} showFileIcons={settings.showFileIcons}
        width={layout.leftWidth}
        pulling={layout.pulling} pullWidth={layout.pullWidth}
        onStartPull={layout.startPull("left")} onCloseMobile={layout.closeAll}
        onSelectNote={handleSelectNote}
        onCreateNote={handleOpenCreate}
        onCreateFolder={store.createFolder}
        onRenameNote={store.renameNote}
        onRenameFolder={store.renameFolder}
        onDuplicateNote={store.duplicateNote}
        onDeleteSelection={requestDeleteSelection}
        onPublishNote={store.publishNoteBySlug}
        onUnpublishNote={store.unpublishNoteBySlug}
        onTogglePinNote={store.setNotePinned}
        onEnableProtection={store.enableNoteProtection}
        onOpenSettings={openSettings}
        onToast={toast}
      />

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[var(--bg-primary)] relative">
        {layout.leftOpen ? <div className="edge-grab left" title="收起侧栏" onMouseDown={layout.startPull("left")} /> : <div className="edge-reveal left" title="展开侧栏" onMouseDown={layout.startPull("left")} />}
        {layout.rightOpen ? <div className="edge-grab right" title="收起抽屉" onMouseDown={layout.startPull("right")} /> : <div className="edge-reveal right" title="展开抽屉" onMouseDown={layout.startPull("right")} />}

        <HeaderBar
          leftOpen={layout.leftOpen} rightOpen={layout.rightOpen} mode={mode}
          activeSlug={store.activeSlug} displayTitle={store.displayTitle}
          onEditTitle={store.editDocumentTitle}
          saveStatus={store.saveStatus} readOnly={store.readOnly || store.locked}
          hasActiveNote={!creating && !!store.activeSlug}
          published={Boolean(store.currentNote?.published)}
          publishing={publishing}
          onToggleLeft={layout.toggleLeft} onToggleRight={layout.toggleRight} onChangeMode={handleChangeMode}
          onSaveNow={() => void handleSaveNow()}
          onPublish={() => void handlePublish()}
          showDayNightToggle={showDayNightToggle}
          isLightScheme={isLightScheme}
          onToggleDayNight={onToggleDayNight}
        />

        {!creating && !store.locked && (
          <FormatToolbar
            cmdCtx={cmdCtx}
            editor={mode === "wysiwym" ? activeEditor : null}
            activeSlug={store.activeSlug}
            disabled={store.readOnly || !store.activeSlug}
            slides={isSlides}
            onInsertSlide={handleInsertSlide}
          />
        )}

        {IS_DEMO && !demoNoticeDismissed && (
          <DemoNoticeBanner
            onDismiss={() => {
              setDemoNoticeDismissed(true);
              try {
                sessionStorage.setItem(DEMO_NOTICE_STORAGE_KEY, "1");
              } catch {
                /* ignore */
              }
            }}
          />
        )}

        {(store.offline || store.pendingSyncCount > 0) && !store.clientOutdated && (
          <div className="px-4 py-2 text-xs text-[var(--accent)] bg-t-accent/10 border-b border-t-accent/25 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 shrink-0">
            {store.offline ? (
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CloudUpload className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>
              {store.offline
                ? store.pendingSyncCount > 0
                  ? `当前处于离线模式（已有 ${store.pendingSyncCount} 篇本地修改待联网同步）`
                  : "当前处于离线模式，可阅读已缓存笔记并继续编辑，联网后自动同步。"
                : `已恢复网络，有 ${store.pendingSyncCount} 篇离线修改待同步。`}
            </span>
            {!store.offline && store.pendingSyncCount > 0 && (
              <button
                type="button"
                disabled={store.syncingOffline}
                onClick={() => void store.syncOfflineOutbox()}
                className="banner-action-btn px-3 py-1 rounded-md bg-[var(--accent)] text-[var(--bg-primary)] text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap touch-manipulation cursor-pointer hover:opacity-90 active:scale-[0.97] disabled:opacity-50 transition-all"
              >
                <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${store.syncingOffline ? "animate-spin" : ""}`} />
                <span>{store.syncingOffline ? "同步中…" : "立即同步"}</span>
              </button>
            )}
          </div>
        )}

        {store.clientOutdated && (
          <div className="px-4 py-2 text-xs text-[var(--danger)] bg-t-danger/10 border-b border-t-danger/30 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>后台已部署新版本，已阻止旧页面写入以防数据覆写，请刷新页面后再编辑。</span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="banner-action-btn px-3 py-1 rounded-md bg-[var(--danger)] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap touch-manipulation cursor-pointer hover:opacity-90 active:scale-[0.97] transition-all"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>立即刷新</span>
            </button>
          </div>
        )}

        {!creating && !store.clientOutdated && store.conflictSlug === store.activeSlug && store.activeSlug && (
          <div className="px-4 py-2 text-xs text-[var(--accent)] bg-[var(--bg-secondary)] border-b border-[var(--border)] flex flex-wrap items-center justify-center gap-x-3 gap-y-2 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>该文章已在其他标签页或服务端更新，已阻止自动保存覆写。</span>
            <button
              type="button"
              onClick={() => void store.reloadActiveNote()}
              className="banner-action-btn px-3 py-1 rounded-md bg-[var(--accent)] text-[var(--bg-primary)] text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap touch-manipulation cursor-pointer hover:opacity-90 active:scale-[0.97] transition-all"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>重新加载最新版</span>
            </button>
          </div>
        )}

        {!creating && store.readOnly && (
          <div className="px-4 py-1.5 text-[11px] text-[var(--accent)] bg-t-panel/70 border-b border-t-border/35 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 shrink-0">
            <Lock className="w-3 h-3 shrink-0" />
            <span>
              {store.currentNote?.protected
                ? "此文章已开启只读保护"
                : "此文档当前不可修改。"}
            </span>
            {store.currentNote?.protected && !isAdmin && <span>仅管理员可解除保护。</span>}
            {store.currentNote?.protected && isAdmin && (
              <button
                type="button"
                data-banner-unlock="1"
                disabled={unlocking}
                onClick={() => void unlockCurrentNote()}
                className="banner-action-btn px-2.5 py-1 rounded-md bg-t-accent/15 hover:bg-t-accent/25 text-[var(--accent)] text-[11px] font-medium inline-flex items-center justify-center shrink-0 whitespace-nowrap touch-manipulation transition-all active:scale-[0.97] cursor-pointer"
              >
                解除只读
              </button>
            )}
          </div>
        )}

        {creating ? (
          <NewArticleView
            notes={store.notes}
            folders={store.folders}
            existingTags={existingTags}
            initialDir={composeDir}
            initialTitle={composeTitle}
            canCancel={!!store.activeSlug}
            templates={templates.customTemplates}
            onCreateTemplate={templates.createTemplate}
            onOpenTemplateManager={() => openSettings("templates")}
            onCancel={() => {
              setComposeDir(null);
              setComposeTitle("");
            }}
            onCreate={handleCreateSubmit}
          />
        ) : !store.activeSlug ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 text-xs text-[var(--text-tertiary)]">
            {store.loading ? (
              <span>加载中...</span>
            ) : (
              <>
                <span>暂无文章，开始创作你的第一篇内容</span>
                <button
                  type="button"
                  onClick={() => handleOpenCreate("")}
                  className="px-4 py-2 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  <span>新建文章</span>
                </button>
              </>
            )}
          </div>
        ) : store.locked ? (
          <div
            className="flex-1 flex items-center justify-center p-6"
            data-note-lock-gate="1"
          >
            <form
              onSubmit={(event) => void handleUnlockNoteSubmit(event)}
              className="w-full max-w-sm rounded-xl border border-t-border bg-[var(--bg-secondary)] p-6 text-center space-y-4 shadow-lg"
            >
              <div className="mx-auto w-11 h-11 rounded-xl bg-t-accent/15 text-[var(--accent)] flex items-center justify-center">
                <Lock className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                  {store.displayTitle || store.activeSlug}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  此文章已加密，请输入密码以解锁查看
                </p>
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  autoFocus
                  autoComplete="off"
                  data-note-unlock-input="1"
                  placeholder="输入访问密码"
                  aria-label="输入访问密码"
                  value={unlockPass}
                  disabled={unlockBusy}
                  onChange={(event) => {
                    setUnlockPass(event.target.value);
                    setUnlockError("");
                  }}
                  className="flex-1 min-w-0 h-9 px-3 rounded-lg border border-t-border bg-[var(--bg-primary)] text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  disabled={unlockBusy || !unlockPass}
                  data-note-unlock-submit="1"
                  className="h-9 px-4 rounded-lg bg-[var(--accent)] text-[#181a1f] text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {unlockBusy ? "解锁中…" : "解锁"}
                </button>
              </div>
              {unlockError && (
                <div role="alert" data-note-unlock-error="1" className="text-xs text-[var(--danger)]">
                  {unlockError}
                </div>
              )}
            </form>
          </div>
        ) : (
          <div className="flex-1 min-h-0 relative overflow-hidden">
            {paperMeta ? (
              <PaperWorkspace
                slug={store.activeSlug}
                md={store.md}
                meta={paperMeta}
                mode={mode}
                readOnly={store.readOnly}
                editorRef={editorRef}
                sourceRef={sourceRef}
                onChange={store.editMd}
                onUploadPdf={handleUploadPaperPdf}
                onToast={toast}
              >
                {editorContent}
              </PaperWorkspace>
            ) : editorContent}
            {mode === "wysiwym" && (
              <TouchQuickBar
                editor={activeEditor}
                cmdCtx={cmdCtx}
                disabled={store.readOnly || store.clientOutdated}
                onOpenContextMenu={setCtxPos}
              />
            )}
          </div>
        )}

        {!creating && (
          <>
            <FindReplaceBar open={fr.open} showReplace={fr.showReplace} query={fr.query} replace={fr.replace} matchCount={fr.matchCount} activeIndex={fr.idx} readOnly={store.readOnly} onQueryChange={fr.setQuery} onReplaceChange={fr.setReplace} onToggleReplace={fr.openReplace} onPrev={fr.prev} onNext={fr.next} onReplaceOne={fr.replaceOne} onReplaceAll={fr.replaceAll} onClose={fr.close} />
            {ac && <WikiLinkAutocomplete query={ac.query} position={{ x: ac.x, y: ac.y }} onSelect={handleAcSelect} onClose={() => setAc(null)} />}
            <WebContextMenu editor={editorRef.current?.getEditor() ?? null} position={ctxPos} onClose={() => setCtxPos(null)} onToast={toast} />
            {exportFormat && isSlides && store.activeSlug && (
              <SlideExportDialog key={store.activeSlug} draft={store} format={exportFormat}
                initialPage={slideSelection?.pageIndex ?? 0} onClose={() => setExportFormat(null)}
                onSuccess={message => toast(message, "success")} />
            )}
            {docExportFormat && !isSlides && store.activeSlug && (
              <DocumentExportDialog
                key={`${store.activeSlug}:${docExportFormat}`}
                markdown={store.md}
                title={store.displayTitle}
                slug={store.activeSlug}
                initialFormat={docExportFormat}
                defaultTheme={theme === "white" ? "light" : "dark"}
                onClose={() => setDocExportFormat(null)}
                onSuccess={(message) => toast(message, "success")}
              />
            )}
            <WebXhsPanel
              open={xhsOpen}
              onClose={() => {
                setXhsOpen(false);
                if (restoreSource.current) handleChangeMode("source");
                restoreSource.current = false;
              }}
              content={store.md}
              title={store.displayTitle}
              editorTheme={theme}
              getContentElement={() => editorRef.current?.cloneDomForExport() ?? null}
            />
            {mathDialog && (
              <MathDialog
                latex={mathDialog.latex}
                block={mathDialog.block}
                lockBlock={mathDialog.pos != null || mathDialog.replace != null}
                canDelete={mathDialog.pos != null || mathDialog.sourceReplace != null}
                readOnly={store.readOnly}
                showLineNumbers={settings.mathLineNumbers}
                macros={mathMacros}
                onConfirm={handleMathConfirm}
                onDelete={handleMathDelete}
                onCancel={handleMathCancel}
              />
            )}
            {tableDialog && !store.readOnly && (
              <TableDialog
                rows={tableDialog.rows}
                cols={tableDialog.cols}
                withHeaderRow={tableDialog.withHeaderRow}
                onConfirm={handleTableConfirm}
                onCancel={handleTableCancel}
              />
            )}
            {rubyDialog && (
              <RubyDialog
                base={rubyDialog.base}
                rt={rubyDialog.rt}
                canDelete={rubyDialog.pos != null}
                readOnly={store.readOnly}
                onConfirm={handleRubyConfirm}
                onDelete={handleRubyDelete}
                onCancel={handleRubyCancel}
              />
            )}
            {linkDialog && (
              <LinkDialog
                text={linkDialog.text}
                href={linkDialog.href}
                isEdit={linkDialog.isEdit}
                readOnly={store.readOnly}
                onConfirm={handleLinkConfirm}
                onRemove={handleLinkRemove}
                onCancel={handleLinkCancel}
              />
            )}
          </>
        )}
      </main>

      <RightDrawer
        open={layout.rightOpen}
        isMobile={layout.isMobile}
        tab={rightTab}
        searchQuery={globalSearchQuery}
        searchFocusTrigger={searchFocusTrigger}
        width={layout.rightWidth}
        pulling={layout.pulling}
        pullWidth={layout.pullWidth}
        activeSlug={store.activeSlug}
        activeDocId={store.activeDocId}
        currentNote={store.currentNote}
        md={store.md}
        hasActiveNote={!creating && !!store.activeSlug}
        readOnly={store.readOnly}
        onCloseMobile={layout.closeAll}
        onTabChange={setRightTab}
        onSearchQueryChange={setGlobalSearchQuery}
        onClearSearchHighlight={handleClearGlobalSearchHighlight}
        onSelectSearchResult={handleSelectSearchResult}
        onStartPull={layout.startPull("right")}
        onJumpHeading={handleJumpHeading}
        onJumpSlide={handleJumpSlide}
        slideSelection={mode === "wysiwym" ? slideSelection : null}
        onUpdateSlidePageMeta={(pageIndex, patch) => editorRef.current?.updateSlidePageMeta(pageIndex, patch) ?? false}
        onSwitchToSource={() => handleChangeMode("source")}
        onTogglePin={(slug, pinned) => void store.setNotePinned(slug, pinned)}
         onPublish={(slug) => void store.publishNoteBySlug(slug)}
         onUnpublish={(slug) => void store.unpublishNoteBySlug(slug)}
        onEnableProtection={store.enableNoteProtection}
        onUnlockProtection={isAdmin ? unlockCurrentNote : undefined}
        onEnableEncryption={store.enableNoteEncryption}
        onDisableEncryption={isAdmin ? store.disableNoteEncryption : undefined}
        locked={store.locked}
        onOpenXhs={() => {
          restoreSource.current = mode === "source";
          if (mode === "source") handleChangeMode("wysiwym");
          if (layout.isMobile) layout.closeAll();
          setXhsOpen(true);
        }}
        onExport={() => {
          downloadTydoraFile(store.activeSlug, store.title, store.md, store.created);
          toast("已导出 .tydora", "success");
        }}
        pageRequest={pageRequest}
        onSlideExport={setExportFormat}
        onDocumentExport={(fmt) => {
          if (layout.isMobile) layout.closeAll();
          setDocExportFormat(fmt);
        }}
        onRequestDelete={() => {
          if (store.activeSlug) requestDeleteSelection({ slugs: [store.activeSlug], dirs: [] });
        }}
        onAddFrontmatter={store.addFrontmatter}
        onUpdateFrontmatter={handleUpdateFrontmatter}
        onHydrateIndexes={() => void store.hydrateUnindexedNotes()}
        isPaper={Boolean(paperMeta)}
        hasPaperPdf={Boolean(paperMeta?.pdfUrl)}
        onReplacePaperPdf={paperMeta ? handleUploadPaperPdf : undefined}
      />
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        settings={settings}
        theme={theme}
        themeManager={themeManager}
        typographyManager={typographyManager}
        resolvedCodeTheme={resolvedCodeTheme}
        activeSlug={store.activeSlug}
        activeTitle={store.displayTitle}
        activeMd={store.md}
        hasActiveNote={!creating && !!store.activeSlug}
        showLogout={authRequired}
        cachingAllOffline={store.cachingAll}
        cachedNoteCount={store.cachedNoteCount}
        totalNoteCount={store.notes.length}
        pendingOfflineCount={store.pendingSyncCount}
        autoOfflineCache={store.autoOfflineCache}
        onToggleAutoOfflineCache={store.setAutoOfflineCache}
        onCacheAllOffline={() => void store.cacheAllNotesForOffline({ includeAssets: true })}
        customTemplates={templates.customTemplates}
        onCreateTemplate={templates.createTemplate}
        onUpdateTemplate={templates.updateTemplate}
        onDeleteTemplate={templates.deleteTemplate}
        onUpdateSettings={onUpdateSettings}
        onResetSettings={() => {
          onResetSettings();
          toast("已恢复默认设置", "info");
        }}
        onThemeChange={onThemeChange}
        onLogout={() => void handleLogout()}
        onClose={() => setSettingsOpen(false)}
      />
      <DeleteModal
        open={deleteTarget !== null}
        title={store.displayTitle}
        heading={deleteTarget?.heading}
        description={deleteTarget?.description}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((x) => x.id !== id))} />
    </div>
  );
}
