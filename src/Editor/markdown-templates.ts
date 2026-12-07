import { getHTMLFromFragment } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { installMarkdownRuleOnce } from "./extensions/markdown-setup";
import {
  rewriteTemplates,
  withProtectedCodeAndMath,
  type TemplateMatch,
  type TemplateName,
} from "@shared/markdown-templates";

export {
  TEMPLATE_NAMES,
  matchTemplateAt,
  splitFirstParam,
  splitParams,
  templateUnsafeReason,
  findTopLevelSeparator,
  parseRubyInner,
  isValidTemplateSource,
  rewriteMarkShorthand,
  withProtectedCodeAndMath,
  rewriteTemplates,
  templateErrorHtml,
  templateErrorEndAt,
  encodeColorParam,
  decodeColorParam,
  stripCssImportant,
  normalizePaletteColor,
  toTranslucentColor,
  colorTemplateHtml,
  colorHtmlTags,
  hiliteHtmlTags,
  hiliteTemplateHtml,
  decodeFontParam,
  fontTemplateHtml,
  fontHtmlTags,
  buildUnderlineCss,
  underlineTemplateHtml,
  underlineHtmlTags,
  type TemplateName,
  type TemplateMatch,
  type PaletteEntry,
  type UnderlineStyle,
} from "@shared/markdown-templates";

/** 收集 parent.child(index) 起（dir=1）或 index-1 起（dir=-1）与 mark 相同的连续文本，拼成 run 文本 */
export function collectMarkRunText(
  parent: any,
  index: number,
  mark: any,
  dir: 1 | -1,
): string {
  const parts: string[] = [];
  let i = dir === 1 ? index : index - 1;
  while (i >= 0 && i < parent.childCount) {
    const child = parent.child(i);
    const has = (child.marks ?? []).some((m: any) => m.eq(mark));
    if (!has) break;
    if (child.isText) {
      if (dir === 1) parts.push(child.text ?? "");
      else parts.unshift(child.text ?? "");
    }
    i += dir;
  }
  return parts.join("");
}

const renderers = new Map<TemplateName, (match: TemplateMatch, rewrittenInner: string) => string | null>();

export function registerTemplateRenderer(
  name: TemplateName,
  render: (match: TemplateMatch, rewrittenInner: string) => string | null,
): void {
  renderers.set(name, render);
}

export function renderRegisteredTemplate(
  match: TemplateMatch,
  rewrittenInner: string,
): string | null {
  return renderers.get(match.name)?.(match, rewrittenInner) ?? null;
}

export function installTemplateRuleOnce(markdownit: any, id = "md_template"): boolean {
  if (!installMarkdownRuleOnce(markdownit, id)) return false;
  markdownit.core.ruler.before("inline", id, (state: any) => {
    for (const token of state.tokens ?? []) {
      if (token?.type !== "inline" || typeof token.content !== "string") continue;
      if (!token.content.includes("{{")) continue;
      token.content = withProtectedCodeAndMath(token.content, (chunk) =>
        rewriteTemplates(
          chunk,
          (m, inner) => renderers.get(m.name)?.(m, inner) ?? null,
        ),
      );
    }
  });
  return true;
}

/** 取某个 mark 的 HTML 开/闭标签（用于内容含 `|`/`}}` 时退回 HTML 形式） */
export function markHtmlTags(mark: any): [string, string] | null {
  try {
    const schema = mark.type.schema;
    const node = schema.text(" ", [mark]);
    const html = getHTMLFromFragment(Fragment.from(node), schema);
    const m = html.match(/^(<.*?>) (<\/.*?>)$/);
    return m ? [m[1], m[2]] : null;
  } catch {
    return null;
  }
}
