import { NodeViewWrapper } from "@tiptap/react";

export default function SlideFrontmatterDashboardView() {
  return (
    <NodeViewWrapper
      as="div"
      className="slide-frontmatter-node"
      data-slide-frontmatter="1"
      contentEditable={false}
      hidden
    />
  );
}
