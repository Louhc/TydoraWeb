/**
 * 极简发布与导出助手：
 * - 发布：flush 自动保存 → 落盘 `.tydora` → 通知服务端按 `slug` 直接 SSG 构建（零浏览器 DOM 克隆与 CSS 抓取）
 * - 导出：复用 `@shared/tydora-format` 统一 `.tydora` v1 契约，保留原始创建时间
 */
import { createTydoraDocument, serializeTydoraDocument } from "@shared/tydora-format";
import { notesApi, type PublishResponse } from "../api/notesApi";

export async function publishNoteDocument(params: {
  slug: string;
  title: string;
  md: string;
  flushSave: () => Promise<void>;
}): Promise<PublishResponse> {
  const { slug, title, md, flushSave } = params;
  await flushSave();
  await notesApi.saveNote(slug, { title, md });
  return notesApi.publishNote({ slug });
}

export function downloadTydoraFile(
  slug: string,
  title: string,
  md: string,
  created?: number,
): void {
  const doc = createTydoraDocument({
    title: title || slug,
    body: md,
    created,
    updated: Date.now(),
  });
  const blob = new Blob([serializeTydoraDocument(doc)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${slug || "post"}.tydora`;
  a.click();
  URL.revokeObjectURL(a.href);
}
