import { Editor } from "@tiptap/core";
import { buildWebExtensions, CODE_THEME_VARS, type WebEditorHandle } from "../web-editor";
import { notesApi } from "../api/notesApi";
import { buildHtmlDoc } from "@/export/exporters";
import { collectDocumentCSS, prepareExportElement } from "@/export/dom";
import type { EditorMode } from "./commands";

export async function publishNoteDocument(params: {
  slug: string;
  title: string;
  md: string;
  mode: EditorMode;
  editorHandle: WebEditorHandle | null;
  flushSave: () => Promise<void>;
}): Promise<void> {
  const { slug, title, md, mode, editorHandle, flushSave } = params;
  await flushSave();
  await notesApi.saveNote(slug, { title, md });

  let dom: HTMLElement | null = null;
  let tempEditor: Editor | null = null;
  if (mode === "wysiwym" && editorHandle) {
    dom = editorHandle.cloneDomForPublish();
  }
  if (!dom) {
    tempEditor = new Editor({ extensions: buildWebExtensions(), content: md });
    dom = tempEditor.view.dom.cloneNode(true) as HTMLElement;
  }

  const { cleanup } = prepareExportElement(dom, "black-yellow", false, title);
  for (const [k, v] of Object.entries(CODE_THEME_VARS)) {
    dom.style.setProperty(k, v);
  }
  const html = buildHtmlDoc(dom, collectDocumentCSS(), "black-yellow", title);
  cleanup();
  tempEditor?.destroy();

  await notesApi.publishNote({ slug, title, html });
}

export function downloadTydoraFile(slug: string, title: string, md: string): void {
  const now = Date.now();
  const doc = { format: "tydora", version: 1, title, created: now, updated: now, body: md };
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${slug || "post"}.tydora`;
  a.click();
  URL.revokeObjectURL(a.href);
}
