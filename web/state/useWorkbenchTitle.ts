import { useEffect } from "react";
import { leafNameOf } from "../utils/notePath";

export const DEFAULT_WORKBENCH_TITLE = "Tydora Web";

export function resolveWorkbenchTitle(activeSlug: string, creating: boolean): string {
  if (creating) return `新建文章 · ${DEFAULT_WORKBENCH_TITLE}`;
  const fileName = activeSlug ? leafNameOf(activeSlug) : "";
  return fileName ? `${fileName} · ${DEFAULT_WORKBENCH_TITLE}` : DEFAULT_WORKBENCH_TITLE;
}

export function useWorkbenchTitle(activeSlug: string, creating: boolean): void {
  useEffect(() => {
    document.title = resolveWorkbenchTitle(activeSlug, creating);
  }, [activeSlug, creating]);

  useEffect(() => () => {
    document.title = DEFAULT_WORKBENCH_TITLE;
  }, []);
}
