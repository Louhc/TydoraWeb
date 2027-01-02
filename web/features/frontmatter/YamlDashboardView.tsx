import { useMemo } from "react";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { AlertTriangle, Code2 } from "lucide-react";
import { parseFrontmatter } from "@shared/frontmatter-format";

export {
  YAML_DASHBOARD_COLLAPSED_STORAGE_KEY,
  readYamlDashboardCollapsed,
  writeYamlDashboardCollapsed,
} from "./FrontmatterInspector";

/**
 * 编辑器文首的 Frontmatter 节点视图：
 * - 正常文档（normal / paper / slides）保持隐藏占位，完整属性编辑已迁移至右侧栏「文档」面板；
 * - 仅当 YAML 语法解析失败时在文首展示一行极简告警条，便于右栏收起时也能及时切源码修复。
 */
export default function YamlDashboardView({ node, extension }: ReactNodeViewProps) {
  const raw = String(node.attrs.raw || "");
  const parsed = useMemo(() => parseFrontmatter(raw), [raw]);

  if (parsed.kind === "invalid") {
    return (
      <NodeViewWrapper
        as="div"
        className="fm-dashboard-wrapper fm-inline-error-banner is-invalid"
        data-type="frontmatter"
        data-frontmatter-error="1"
        contentEditable={false}
      >
        <AlertTriangle aria-hidden="true" />
        <div className="fm-inline-error-text">
          <strong>YAML 语法解析失败{parsed.line ? `（第 ${parsed.line} 行）` : ""}</strong>
          <span>{parsed.reason}，已保护原文未做修改</span>
        </div>
        <button type="button" onClick={() => extension.options.onSwitchToSource?.()}>
          <Code2 aria-hidden="true" />切至源码修复
        </button>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper
      as="div"
      className="fm-hidden-node"
      data-type="frontmatter"
      data-dashboard-kind={parsed.kind}
      contentEditable={false}
      hidden
    />
  );
}
