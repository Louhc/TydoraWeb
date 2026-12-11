import type { PaperReaderManifest } from "./paperManifest";
import { readPaperReaderState, updatePaperReaderState } from "./paperReaderState";

export type PaperMobilePanel = "notes" | "pdf";

const panelScrollPositions = new WeakMap<Element, { notes: number; pdf: number | null }>();

export function constrainPaperNotesPercent(value: number, availableWidth: number, viewportWidth: number): number {
  const fallback = 44;
  if (!Number.isFinite(value)) return fallback;
  if (viewportWidth < 900 || availableWidth <= 0) return Math.max(20, Math.min(80, value));
  const noteMinimum = viewportWidth >= 1100 ? 360 : 320;
  const pdfMinimum = viewportWidth >= 1100 ? 480 : 420;
  const minimum = noteMinimum / availableWidth * 100;
  const maximum = 100 - pdfMinimum / availableWidth * 100;
  return minimum > maximum ? fallback : Math.max(minimum, Math.min(maximum, value));
}

export function setPaperMobilePanel(workspace: Element, panel: PaperMobilePanel): void {
  if (workspace.getAttribute("data-mobile-panel") !== panel) {
    const previous = panelScrollPositions.get(workspace) || { notes: 0, pdf: null };
    const current = workspace.getAttribute("data-mobile-panel");
    const notes = workspace.querySelector<HTMLElement>(".paper-notes");
    const pdf = workspace.querySelector<HTMLElement>(".pdf-scroller");
    if (current === "notes" && notes) previous.notes = notes.scrollTop;
    if (current === "pdf" && pdf) previous.pdf = pdf.scrollTop;
    panelScrollPositions.set(workspace, previous);
    workspace.setAttribute("data-mobile-panel", panel);
    requestAnimationFrame(() => {
      const saved = panelScrollPositions.get(workspace);
      if (!saved || workspace.getAttribute("data-mobile-panel") !== panel) return;
      if (panel === "notes" && notes) notes.scrollTo({ top: saved.notes, behavior: "instant" });
      if (panel === "pdf" && pdf && saved.pdf !== null) pdf.scrollTo({ top: saved.pdf, behavior: "instant" });
    });
  }
  workspace.querySelectorAll<HTMLButtonElement>("[data-paper-panel]").forEach((button) => {
    const selected = button.dataset.paperPanel === panel;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function installPaperWorkspace(workspace: HTMLElement, manifest: PaperReaderManifest): () => void {
  const notes = workspace.querySelector<HTMLElement>(".paper-notes");
  const splitter = workspace.querySelector<HTMLElement>(".paper-splitter");
  const storage = browserStorage();
  let notesPercent = readPaperReaderState(storage, manifest.paperId, manifest.pdfHash).notesPercent;
  let preferredNotesPercent = notesPercent;
  let dragging = false;

  const applyNotesPercent = (value: number) => {
    preferredNotesPercent = value;
    const width = workspace.clientWidth - (splitter?.offsetWidth || 0);
    notesPercent = constrainPaperNotesPercent(value, width, window.innerWidth);
    workspace.style.setProperty("--paper-notes-size", `${notesPercent}%`);
    splitter?.setAttribute("aria-valuenow", String(Math.round(notesPercent)));
    splitter?.setAttribute("aria-valuetext", `笔记 ${Math.round(notesPercent)}%，PDF ${Math.round(100 - notesPercent)}%`);
  };
  applyNotesPercent(notesPercent);

  const persistSplit = () => updatePaperReaderState(storage, manifest.paperId, manifest.pdfHash, { notesPercent: preferredNotesPercent });
  const onSplitterPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !splitter) return;
    dragging = true;
    splitter.setPointerCapture(event.pointerId);
    workspace.setAttribute("data-resizing", "true");
    event.preventDefault();
  };
  const onSplitterPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const bounds = workspace.getBoundingClientRect();
    applyNotesPercent((event.clientX - bounds.left) / bounds.width * 100);
  };
  const stopDragging = () => {
    if (!dragging) return;
    dragging = false;
    workspace.removeAttribute("data-resizing");
    persistSplit();
  };
  const resetSplit = () => {
    applyNotesPercent(44);
    persistSplit();
  };
  const onSplitterKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
    event.preventDefault();
    applyNotesPercent(event.key === "Home" ? 44 : notesPercent + (event.key === "ArrowLeft" ? -2 : 2));
    persistSplit();
  };
  splitter?.addEventListener("dblclick", resetSplit);
  splitter?.addEventListener("pointerdown", onSplitterPointerDown);
  splitter?.addEventListener("pointermove", onSplitterPointerMove);
  splitter?.addEventListener("pointerup", stopDragging);
  splitter?.addEventListener("pointercancel", stopDragging);
  splitter?.addEventListener("keydown", onSplitterKeyDown);

  const onClick = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const panelButton = target.closest<HTMLButtonElement>("[data-paper-panel]");
    if (panelButton && workspace.contains(panelButton)) {
      setPaperMobilePanel(workspace, panelButton.dataset.paperPanel === "pdf" ? "pdf" : "notes");
      return;
    }
    if (target.closest("[data-paper-back-notes]")) {
      setPaperMobilePanel(workspace, "notes");
      workspace.querySelector<HTMLButtonElement>('[data-paper-panel="notes"]')?.focus();
      return;
    }
    const tocLink = target.closest<HTMLAnchorElement>("a.paper-toc-link");
    if (!tocLink || !notes || !workspace.contains(tocLink)) return;
    const id = decodeURIComponent(tocLink.hash.slice(1));
    const heading = id ? notes.querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null;
    if (!heading) return;
    event.preventDefault();
    const top = notes.scrollTop + heading.getBoundingClientRect().top - notes.getBoundingClientRect().top - 20;
    notes.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    window.history.replaceState(null, "", `#${encodeURIComponent(id)}`);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || !target.matches("[data-paper-panel]")) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextPanel = event.key === "Home"
      ? "notes"
      : event.key === "End"
        ? "pdf"
        : target.dataset.paperPanel === "notes" ? "pdf" : "notes";
    setPaperMobilePanel(workspace, nextPanel);
    workspace.querySelector<HTMLButtonElement>(`[data-paper-panel="${nextPanel}"]`)?.focus();
  };
  workspace.addEventListener("click", onClick);
  workspace.addEventListener("keydown", onKeyDown);
  setPaperMobilePanel(workspace, workspace.getAttribute("data-mobile-panel") === "pdf" ? "pdf" : "notes");
  workspace.setAttribute("data-paper-ready", "true");

  const onResize = () => {
    const preferred = preferredNotesPercent;
    applyNotesPercent(preferred);
  };
  window.addEventListener("resize", onResize);
  return () => {
    workspace.removeEventListener("click", onClick);
    workspace.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", onResize);
    splitter?.removeEventListener("dblclick", resetSplit);
    splitter?.removeEventListener("pointerdown", onSplitterPointerDown);
    splitter?.removeEventListener("pointermove", onSplitterPointerMove);
    splitter?.removeEventListener("pointerup", stopDragging);
    splitter?.removeEventListener("pointercancel", stopDragging);
    splitter?.removeEventListener("keydown", onSplitterKeyDown);
  };
}
