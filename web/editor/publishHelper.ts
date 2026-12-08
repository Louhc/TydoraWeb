/**
 * 极简发布与导出助手：
 * - 发布：先 flush 挂起的自动保存（复用乐观锁 expectedUpdated），再直接通知服务端按 `slug` SSG 构建
 * - 导出：复用 `@shared/tydora-format` 统一 `.tydora` v1 契约，保留原始创建时间
 */
import { createTydoraDocument, serializeTydoraDocument } from "@shared/tydora-format";
import { notesApi, type PublishResponse } from "../api/notesApi";

export async function publishNoteDocument(params: {
  slug: string;
  flushSave: () => Promise<boolean | void>;
}): Promise<PublishResponse> {
  const { slug, flushSave } = params;
  const saved = await flushSave();
  if (saved === false) {
    throw new Error("当前修改尚未保存成功，请先解决保存错误后再发布");
  }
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
