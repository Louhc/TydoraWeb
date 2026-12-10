import type { PaperReaderManifest } from "./paperManifest";
import { readPaperReaderState, updatePaperReaderState } from "./paperReaderState";

export type PaperMobilePanel = "notes" | "pdf";

const panelScrollPositions = new WeakMap<Element, { notes: number; pdf: number }>();

export function setPaperMobilePanel(workspace: Element, panel: PaperMobilePanel): void {
  if (workspace.getAttribute("data-mobile-panel") !== panel) {
    const previous = panelScrollPositions.get(workspace) || { notes: 0, pdf: 0 };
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
      if (panel === "notes" && notes) notes.scrollTop = saved.notes;
      if (panel === "pdf" && pdf) pdf.scrollTop = saved.pdf;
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
  let dragging = false;

  const applyNotesPercent = (value: number) => {
    workspace.style.setProperty("--paper-notes-size", `${value}%`);
    splitter?.setAttribute("aria-valuenow", String(Math.round(value)));
    if (!window.matchMedia("(min-width: 1100px)").matches) {
      notesPercent = value;
      return;
    }
    const width = workspace.clientWidth - (splitter?.offsetWidth || 0);
    const minimum = width > 0 ? 440 / width * 100 : 20;
    const maximum = width > 0 ? 100 - 560 / width * 100 : 80;
    notesPercent = minimum > maximum
      ? 44
      : Math.max(minimum, Math.min(maximum, value));
    workspace.style.setProperty("--paper-notes-size", `${notesPercent}%`);
    splitter?.setAttribute("aria-valuenow", String(Math.round(notesPercent)));
  };
  applyNotesPercent(notesPercent);

  const persistSplit = () => updatePaperReaderState(storage, manifest.paperId, manifest.pdfHash, { notesPercent });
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
  const onSplitterKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
    event.preventDefault();
    applyNotesPercent(event.key === "Home" ? 44 : notesPercent + (event.key === "ArrowLeft" ? -2 : 2));
    persistSplit();
  };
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
  workspace.addEventListener("click", onClick);
  setPaperMobilePanel(workspace, workspace.getAttribute("data-mobile-panel") === "pdf" ? "pdf" : "notes");
  workspace.setAttribute("data-paper-ready", "true");

  const onResize = () => applyNotesPercent(notesPercent);
  window.addEventListener("resize", onResize);
  return () => {
    workspace.removeEventListener("click", onClick);
    window.removeEventListener("resize", onResize);
    splitter?.removeEventListener("pointerdown", onSplitterPointerDown);
    splitter?.removeEventListener("pointermove", onSplitterPointerMove);
    splitter?.removeEventListener("pointerup", stopDragging);
    splitter?.removeEventListener("pointercancel", stopDragging);
    splitter?.removeEventListener("keydown", onSplitterKeyDown);
  };
}
