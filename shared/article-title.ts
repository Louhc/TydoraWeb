import MarkdownIt from "markdown-it";
import { readDocumentMetadata } from "./frontmatter-format";
import { normalizeHeadingText, splitFrontmatter } from "./tydora-format";

export type ArticleTitleSource = "frontmatter" | "h1" | "metadata" | "slug" | "fallback";

export interface ArticleH1 {
  text: string;
  /** 1-based line in the original Markdown, including Frontmatter. */
  line: number | null;
}

export interface ArticleTitleResolution {
  displayTitle: string;
  source: ArticleTitleSource;
  headingLine: number | null;
}

const markdown = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  breaks: false,
});

function parseArticleH1s(body: string | null | undefined, firstOnly = false): ArticleH1[] {
  if (typeof body !== "string" || body.length === 0) return [];

  const { body: markdownBody, bodyStartLine } = splitFrontmatter(body);
  const tokens = markdown.parse(markdownBody, {});
  const headings: ArticleH1[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const heading = tokens[i];
    if (heading.type !== "heading_open" || heading.tag !== "h1" || heading.level !== 0) {
      continue;
    }

    const inline = tokens[i + 1];
    if (inline?.type !== "inline") continue;
    const text = normalizeHeadingText(inline.content);
    if (!text) continue;

    const line = heading.map ? bodyStartLine + heading.map[0] + 1 : null;
    headings.push({ text, line });
    if (firstOnly) break;
  }

  return headings;
}

export function extractArticleH1s(body?: string | null): ArticleH1[] {
  return parseArticleH1s(body);
}

export function extractFirstArticleH1(body?: string | null): ArticleH1 | null {
  return parseArticleH1s(body, true)[0] ?? null;
}

export function resolveArticleTitle(input: {
  slug: string;
  metadataTitle?: string | null;
  body?: string | null;
}): ArticleTitleResolution {
  const { title } = readDocumentMetadata(input.body);
  if (title) {
    return { displayTitle: title, source: "frontmatter", headingLine: null };
  }

  const h1 = extractFirstArticleH1(input.body);
  if (h1) {
    return { displayTitle: h1.text, source: "h1", headingLine: h1.line };
  }

  const metadataTitle = typeof input.metadataTitle === "string" ? input.metadataTitle.trim() : "";
  if (metadataTitle) {
    return { displayTitle: metadataTitle, source: "metadata", headingLine: null };
  }

  const slug = typeof input.slug === "string" ? input.slug : "";
  const basename = slug.split("/").pop()?.trim() ?? "";
  if (basename) {
    return { displayTitle: basename, source: "slug", headingLine: null };
  }

  return { displayTitle: "未命名文章", source: "fallback", headingLine: null };
}
