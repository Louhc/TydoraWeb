import { requestSlidePdf } from "../../../api/notesApi";
import { fileName } from "./snapshot";
import type { Adapter } from "./useSlideExport";

export const pdf: Adapter = async (job, { content }, signal) => {
  const { theme, slides } = content;
  const images = content.images.map(({ id, mime, bytes }) => ({ id, mime, bytes }));
  const blob = await requestSlidePdf({ theme, slides, images }, signal);
  return { format: "pdf", name: fileName(job), mime: "application/pdf", pageCount: slides.length, blob };
};
