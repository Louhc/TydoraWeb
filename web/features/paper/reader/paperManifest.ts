import { normalizePaperRef, type PaperRefAnchor } from "@shared/paper-format";

export interface PaperReaderManifest {
  schema: 1;
  paperId: string;
  pdfUrl: string;
  pdfHash: string;
  pageCount: number | null;
  anchors: PaperRefAnchor[];
  anchorConflicts: string[];
}

export function parsePaperReaderManifest(value: unknown): PaperReaderManifest {
  if (!value || typeof value !== "object") throw new Error("论文 Manifest 格式无效");
  const candidate = value as Record<string, unknown>;
  const paperId = typeof candidate.paperId === "string" ? candidate.paperId : "";
  const pdfUrl = typeof candidate.pdfUrl === "string" ? candidate.pdfUrl : "";
  const pdfHash = typeof candidate.pdfHash === "string" ? candidate.pdfHash : "";
  const pageCount = candidate.pageCount;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (candidate.schema !== 1 || !uuid.test(paperId)) throw new Error("论文 Manifest 缺少有效的 paperId");
  if (!/^[0-9a-f]{64}$/i.test(pdfHash)) throw new Error("论文 Manifest 缺少有效的 PDF SHA-256");
  if (!pdfUrl.startsWith("/") || pdfUrl.startsWith("//")) throw new Error("PDF 必须使用同源内部路径");
  const expectedSuffix = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  if (!pdfUrl.endsWith(expectedSuffix)) throw new Error("PDF 路径与版本哈希不一致");
  if (pageCount !== null && (!Number.isInteger(pageCount) || Number(pageCount) <= 0)) {
    throw new Error("论文 Manifest 页数无效");
  }
  const rawAnchors = candidate.anchors === undefined ? [] : candidate.anchors;
  if (!Array.isArray(rawAnchors)) throw new Error("论文 Manifest Anchor 列表无效");
  const anchors: PaperRefAnchor[] = [];
  const anchorIds = new Set<string>();
  const anchorConflicts = new Set<string>(
    Array.isArray(candidate.anchorConflicts)
      ? candidate.anchorConflicts.filter((id): id is string => typeof id === "string")
      : [],
  );
  for (const rawAnchor of rawAnchors) {
    const anchor = normalizePaperRef(rawAnchor);
    if (!anchor) throw new Error("论文 Manifest 包含无效 Anchor");
    if (anchorIds.has(anchor.anchorId)) {
      anchorConflicts.add(anchor.anchorId);
      continue;
    }
    anchorIds.add(anchor.anchorId);
    anchors.push(anchor);
  }
  return {
    schema: 1,
    paperId,
    pdfUrl,
    pdfHash,
    pageCount: pageCount as number | null,
    anchors,
    anchorConflicts: Array.from(anchorConflicts),
  };
}
