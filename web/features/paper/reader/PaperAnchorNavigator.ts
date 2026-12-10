import { setPaperMobilePanel } from "./paperWorkspace";

export const PAPER_READER_NAVIGATE_EVENT = "paper-reader:navigate";

export interface PaperReaderNavigateDetail {
  anchorId: string;
  updateUrl: boolean;
}

export function paperAnchorIdFromHash(hash: string): string {
  if (!hash.startsWith("#paperref=")) return "";
  return new URLSearchParams(hash.slice(1)).get("paperref")?.trim() || "";
}

export function paperAnchorHash(anchorId: string): string {
  return `#paperref=${encodeURIComponent(anchorId)}`;
}

export function installPaperAnchorBridge(workspace: Element, mountElement: HTMLElement): () => void {
  const onClick = (event: Event) => {
    const mouseEvent = event as MouseEvent;
    if (event.defaultPrevented || mouseEvent.button !== 0 || mouseEvent.metaKey || mouseEvent.ctrlKey || mouseEvent.shiftKey || mouseEvent.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest("a.paper-ref[data-paper-anchor]");
    if (!link || !workspace.contains(link)) return;
    const anchorId = link.getAttribute("data-paper-anchor") || "";
    if (!anchorId) return;
    event.preventDefault();
    setPaperMobilePanel(workspace, "pdf");
    const detail: PaperReaderNavigateDetail = { anchorId, updateUrl: true };
    mountElement.dispatchEvent(new CustomEvent<PaperReaderNavigateDetail>(PAPER_READER_NAVIGATE_EVENT, { detail }));
  };
  workspace.addEventListener("click", onClick);
  return () => workspace.removeEventListener("click", onClick);
}
