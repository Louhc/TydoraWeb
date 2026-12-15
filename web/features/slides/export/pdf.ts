import { requestSlidePdf } from "../../../api/notesApi";
import { fileName, type ExportSnapshot } from "./snapshot";
import type { preparePdf } from "./resources";

export async function pdf(job: ExportSnapshot, content: Awaited<ReturnType<typeof preparePdf>>, signal: AbortSignal) {
  const { theme, slides } = content;
  const images = content.images.map(({ id, mime, bytes }) => ({ id, mime, bytes }));
  const blob = await requestSlidePdf({ theme, slides, images }, signal);
  return { format: "pdf" as const, name: fileName(job), mime: "application/pdf", pageCount: slides.length, blob };
}
