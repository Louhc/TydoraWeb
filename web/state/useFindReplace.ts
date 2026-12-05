import { useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { findMarkdownMatches } from "@/Editor/markdown-search";
import { getCachedPositionMap, mdOffsetToPmPos } from "@/Editor/markdown-position-map";
import type { WebEditorHandle } from "../web-editor";
import type { WebSourceHandle } from "../web-source-editor";
import type { EditorMode } from "../editor/commands";

interface UseFindReplaceOptions {
  md: string;
  mode: EditorMode;
  activeSlug: string;
  editorRef: RefObject<WebEditorHandle | null>;
  sourceRef: RefObject<WebSourceHandle | null>;
  onApplyMd: (nextMd: string) => void;
}

export function useFindReplace({
  md,
  mode,
  activeSlug,
  editorRef,
  sourceRef,
  onApplyMd,
}: UseFindReplaceOptions) {
  const [open, setOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [query, setQuery] = useState("");
  const [replace, setReplace] = useState("");
  const [idx, setIdx] = useState(0);

  const matches = useMemo(
    () => (open && query ? findMarkdownMatches(md, query) : []),
    [open, query, md],
  );

  useEffect(() => {
    if (mode !== "wysiwym") return;
    if (open && query) editorRef.current?.setSearchHighlight(query);
    else editorRef.current?.clearSearchHighlight();
  }, [open, query, mode, activeSlug, editorRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        setOpen(true);
        setShowReplace(false);
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        setOpen(true);
        setShowReplace(true);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const goto = useCallback(
    (index: number) => {
      if (!matches.length) return;
      const nextIdx = ((index % matches.length) + matches.length) % matches.length;
      setIdx(nextIdx);
      const m = matches[nextIdx];
      if (mode === "source") {
        sourceRef.current?.select(m.mdFrom, m.mdTo);
        return;
      }
      const ed = editorRef.current?.getEditor();
      if (!ed) return;
      const map = getCachedPositionMap(ed);
      editorRef.current?.setSelection(mdOffsetToPmPos(map, m.mdFrom), mdOffsetToPmPos(map, m.mdTo));
      editorRef.current?.scrollIntoView();
      editorRef.current?.setSearchHighlightCurrent(m.mdFrom, m.mdTo);
    },
    [matches, mode, editorRef, sourceRef],
  );

  const replaceOne = useCallback(() => {
    const m = matches[idx];
    if (!m) return;
    onApplyMd(md.slice(0, m.mdFrom) + replace + md.slice(m.mdTo));
  }, [matches, idx, md, replace, onApplyMd]);

  const replaceAll = useCallback(() => {
    if (!matches.length) return;
    let out = md;
    for (let i = matches.length - 1; i >= 0; i--) {
      const m = matches[i];
      out = out.slice(0, m.mdFrom) + replace + out.slice(m.mdTo);
    }
    onApplyMd(out);
  }, [matches, md, replace, onApplyMd]);

  return {
    open,
    showReplace,
    query,
    replace,
    idx,
    matchCount: matches.length,
    setQuery: (q: string) => {
      setQuery(q);
      setIdx(0);
    },
    setReplace,
    openReplace: () => setShowReplace(true),
    close: () => setOpen(false),
    prev: () => goto(idx - 1),
    next: () => goto(idx + 1),
    replaceOne,
    replaceAll,
  };
}
