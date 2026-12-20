import {
  estimateReadingMinutes,
  extractFrontmatterTags,
  extractLatexPreamble,
  parseSlideDeck,
  renderTydoraMarkdown,
} from "../dist/shared.mjs";
import { postHref } from "./templates.mjs";

export function createPublishedWikiLinkResolver(entries, basePath = "") {
  const wikiMap = new Map();
  const aliasOwners = new Map();
  for (const entry of entries) {
    wikiMap.set(entry.slug, postHref(basePath, entry.slug));
    const aliases = new Set([entry.displayTitle, entry.slug.split("/").pop()].filter(Boolean));
    for (const alias of aliases) {
      if (!aliasOwners.has(alias)) aliasOwners.set(alias, entry.slug);
      else if (aliasOwners.get(alias) !== entry.slug) aliasOwners.set(alias, null);
    }
  }
  for (const [alias, owner] of aliasOwners) {
    if (owner && !wikiMap.has(alias)) wikiMap.set(alias, postHref(basePath, owner));
  }
  return (target) => wikiMap.get(target) ?? null;
}

export function renderSlideDeck(markdown, { basePath = "", wikiLinkResolver } = {}) {
  const deck = parseSlideDeck(markdown);
  const latexPreamble = extractLatexPreamble(markdown);
  const renderedSlides = deck.slides.map((slide) => ({
    slide,
    rendered: renderTydoraMarkdown(slide.markdown, {
      headingIdPrefix: slide.headingIdPrefix,
      basePath,
      wikiLinkResolver,
      latexPreamble,
    }),
  }));
  const words = renderedSlides.reduce((total, item) => total + item.rendered.words, 0);
  const rendered = {
    html: renderedSlides.map((item) => item.rendered.html).join("\n"),
    toc: renderedSlides.flatMap((item) => item.rendered.toc),
    words,
    readingMinutes: estimateReadingMinutes(words),
    excerpt: renderedSlides.find((item) => item.rendered.excerpt.trim())?.rendered.excerpt || "",
    tags: extractFrontmatterTags(markdown),
    hasMath: renderedSlides.some((item) => item.rendered.hasMath),
    paperAnchors: renderedSlides.flatMap((item) => item.rendered.paperAnchors),
    paperAnchorConflicts: Array.from(new Set(renderedSlides.flatMap((item) => item.rendered.paperAnchorConflicts))),
  };
  const slides = renderedSlides.map(({ slide, rendered: slideRendered }) => ({
    index: slide.index,
    id: slide.id,
    startLine: slide.startLine,
    layout: slide.layout,
    background: slide.background,
    className: slide.className,
    html: slideRendered.html,
  }));
  return { deck, rendered, slides, meta: deck.meta, errors: deck.errors };
}
