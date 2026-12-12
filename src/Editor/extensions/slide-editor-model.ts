import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { parseFrontmatter } from "@shared/frontmatter-format";
import {
  patchSlidePageMeta,
  type SlideLayout,
  type SlidePageMetaPatch,
} from "@shared/slides-format";

export interface SlidePageLocation {
  index: number;
  boundaryPos: number | null;
  frontmatterPos: number | null;
  contentPos: number | null;
}

export interface SlideSelectionSnapshot {
  pageIndex: number;
  pageCount: number;
  raw: string;
  defaultLayout: SlideLayout;
  editable: boolean;
  headingText: string | null;
  headingOccurrence: number | null;
}

export function isSlidesDocument(doc: ProseMirrorNode): boolean {
  const frontmatter = doc.firstChild;
  return frontmatter?.type.name === "frontmatter" &&
    parseFrontmatter(String(frontmatter.attrs.raw || "")).kind === "slides";
}

export function getSlidePages(doc: ProseMirrorNode): SlidePageLocation[] {
  if (!isSlidesDocument(doc)) return [];
  const pages: SlidePageLocation[] = [{
    index: 0,
    boundaryPos: null,
    frontmatterPos: null,
    contentPos: null,
  }];
  let current = pages[0];
  let bodyIndex = 0;

  doc.forEach((child, offset, childIndex) => {
    if (child.type.name === "frontmatter" && offset === 0) return;
    if (child.type.name === "horizontalRule" && child.attrs.marker === "---") {
      const firstPageConfigOpening = bodyIndex === 0 && doc.child(childIndex + 1)?.type.name === "slideFrontmatter";
      if (!firstPageConfigOpening) {
        current = {
          index: pages.length,
          boundaryPos: offset,
          frontmatterPos: null,
          contentPos: null,
        };
        pages.push(current);
      }
    } else if (child.type.name === "slideFrontmatter") {
      current.frontmatterPos = offset;
    } else if (current.contentPos === null) {
      current.contentPos = offset;
    }
    bodyIndex++;
  });
  return pages;
}

function pageAtPosition(pages: SlidePageLocation[], position: number): SlidePageLocation {
  let current = pages[0];
  for (const page of pages) {
    if (page.boundaryPos === null) continue;
    if (position < page.boundaryPos) break;
    current = page;
  }
  return current;
}

export function getSlidePageIndexAtPosition(doc: ProseMirrorNode, position: number): number {
  const pages = getSlidePages(doc);
  return pages.length > 0 ? pageAtPosition(pages, position).index : 0;
}

export function readSlideSelection(doc: ProseMirrorNode, head: number, editable = true): SlideSelectionSnapshot | null {
  const pages = getSlidePages(doc);
  if (pages.length === 0) return null;
  const page = pageAtPosition(pages, head);
  const raw = page.frontmatterPos === null
    ? "---"
    : String(doc.nodeAt(page.frontmatterPos)?.attrs.raw || "---");
  const occurrences = new Map<string, number>();
  let headingText: string | null = null;
  let headingOccurrence: number | null = null;

  doc.forEach((child, offset) => {
    if (child.type.name !== "heading") return;
    const text = child.textContent.trim();
    const occurrence = occurrences.get(text) ?? 0;
    occurrences.set(text, occurrence + 1);
    if (offset <= head && pageAtPosition(pages, offset).index === page.index) {
      headingText = text;
      headingOccurrence = occurrence;
    }
  });

  return {
    pageIndex: page.index,
    pageCount: pages.length,
    raw,
    defaultLayout: page.index === 0 ? "cover" : "default",
    editable,
    headingText,
    headingOccurrence,
  };
}

export function updateSlidePageMeta(editor: Editor, pageIndex: number, patch: SlidePageMetaPatch): boolean {
  if (!editor.isEditable) return false;
  const { doc } = editor.state;
  const page = getSlidePages(doc)[pageIndex];
  if (!page) return false;
  const frontmatter = page.frontmatterPos === null ? null : doc.nodeAt(page.frontmatterPos);
  const raw = frontmatter ? String(frontmatter.attrs.raw || "") : "---";
  const nextRaw = patchSlidePageMeta(raw, patch);
  if (nextRaw === raw) return false;

  const tr = editor.state.tr;
  if (frontmatter && page.frontmatterPos !== null) {
    tr.setNodeMarkup(page.frontmatterPos, undefined, { ...frontmatter.attrs, raw: nextRaw });
  } else {
    const frontmatterType = editor.schema.nodes.slideFrontmatter;
    const horizontalRuleType = editor.schema.nodes.horizontalRule;
    if (!frontmatterType || !horizontalRuleType) return false;
    const frontmatterNode = frontmatterType.create({ raw: nextRaw });
    if (pageIndex === 0) {
      const insertPos = doc.firstChild?.type.name === "frontmatter" ? doc.firstChild.nodeSize : 0;
      tr.insert(insertPos, [horizontalRuleType.create({ marker: "---" }), frontmatterNode]);
    } else {
      if (page.boundaryPos === null) return false;
      const boundary = doc.nodeAt(page.boundaryPos);
      if (!boundary) return false;
      tr.insert(page.boundaryPos + boundary.nodeSize, frontmatterNode);
    }
  }
  editor.view.dispatch(tr);
  return true;
}

export function scrollToSlide(editor: Editor, pageIndex: number): boolean {
  if (editor.isDestroyed) return false;
  const { doc } = editor.state;
  const page = getSlidePages(doc)[pageIndex];
  if (!page) return false;
  let selection;
  try {
    if (page.contentPos !== null) {
      selection = TextSelection.near(doc.resolve(Math.min(page.contentPos + 1, doc.content.size)));
    } else if (page.boundaryPos !== null) {
      selection = NodeSelection.create(doc, page.boundaryPos);
    } else if (page.frontmatterPos !== null) {
      selection = NodeSelection.create(doc, page.frontmatterPos);
    } else {
      selection = TextSelection.near(doc.resolve(doc.content.size));
    }
  } catch {
    return false;
  }
  editor.commands.focus();
  editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
  return true;
}
