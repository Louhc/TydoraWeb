import { useEffect, useMemo, useState } from "react";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { AlertTriangle, Code2, LayoutDashboard, Settings2 } from "lucide-react";
import { getSlidePageIndexAtPosition } from "@/Editor/extensions/slide-editor-model";
import { readSlidePageMeta, SLIDE_LAYOUT_LABELS } from "./SlidePageControls";

export default function SlideFrontmatterDashboardView({ node, editor, extension, getPos }: ReactNodeViewProps) {
  const raw = String(node.attrs.raw || "");
  const [pageIndex, setPageIndex] = useState(0);
  const defaultLayout = pageIndex === 0 ? "cover" : "default";
  const meta = useMemo(() => readSlidePageMeta(raw, defaultLayout), [raw, defaultLayout]);

  useEffect(() => {
    const sync = () => {
      try {
        const position = getPos();
        if (typeof position === "number") setPageIndex(getSlidePageIndexAtPosition(editor.state.doc, position));
      } catch {
        return;
      }
    };
    editor.on("transaction", sync);
    editor.on("update", sync);
    sync();
    return () => {
      editor.off("transaction", sync);
      editor.off("update", sync);
    };
  }, [editor, getPos]);

  const pageNumber = pageIndex + 1;
  if (meta.structuralError) {
    return (
      <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-invalid is-slide-page" data-slide-frontmatter="1" data-dashboard-kind="slide-page" contentEditable={false}>
        <div className="fm-invalid-heading">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>第 {pageNumber} 页设置解析失败</strong>
            <span>{meta.structuralError}，已保护原文未做修改</span>
          </div>
          <button type="button" onClick={() => extension.options.onSwitchToSource?.()}>
            <Code2 aria-hidden="true" />切至源码修复
          </button>
        </div>
        <pre className="fm-invalid-source"><code>{raw}</code></pre>
      </NodeViewWrapper>
    );
  }

  const summary = [
    meta.layoutValid ? SLIDE_LAYOUT_LABELS[meta.layoutValue as keyof typeof SLIDE_LAYOUT_LABELS] : "布局无效",
    meta.classValue || "默认样式",
    meta.backgroundValue ? "自定义背景" : "默认背景",
  ].join(" · ");

  return (
    <NodeViewWrapper
      as="div"
      className="fm-dashboard-wrapper is-slide-page is-compact"
      data-slide-frontmatter="1"
      data-dashboard-kind="slide-page"
      data-slide-page={pageNumber}
      contentEditable={false}
    >
      <div className="fm-dashboard-heading">
        <LayoutDashboard aria-hidden="true" />
        <span className="fm-heading-title">第 {pageNumber} 页</span>
        <span className="fm-heading-summary">{summary}</span>
        <button
          type="button"
          className="slide-page-inspector-button"
          aria-label={`打开第 ${pageNumber} 页检查器`}
          title="在右侧检查器中编辑当前页"
          data-open-slide-inspector={pageNumber}
          onClick={() => extension.options.onOpenSlideInspector?.(pageIndex)}
        >
          <Settings2 aria-hidden="true" />
          <span>页面设置</span>
        </button>
      </div>
    </NodeViewWrapper>
  );
}
