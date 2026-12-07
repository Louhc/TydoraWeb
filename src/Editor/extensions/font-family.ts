import { Mark, mergeAttributes, getStyleProperty } from "@tiptap/core";
import {
  collectMarkRunText,
  decodeFontParam,
  fontHtmlTags,
  fontTemplateHtml,
  installTemplateRuleOnce,
  registerTemplateRenderer,
  splitFirstParam,
  stripCssImportant,
  templateUnsafeReason,
} from "../markdown-templates";

function parseFontFamilyFromElement(element: HTMLElement): string | null {
  const raw =
    element.getAttribute("data-font") ||
    getStyleProperty(element, "font-family") ||
    element.style?.fontFamily ||
    "";
  return decodeFontParam(stripCssImportant(raw));
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    fontFamily: {
      /** 给选区（或之后输入的文字）设置字体族，传 CSS font-family 值（如 `LiSu`、`KaiTi`）。 */
      setFontFamily: (family: string) => ReturnType;
      /** 清除字体族，回到主题默认字体。 */
      unsetFontFamily: () => ReturnType;
    };
  }
}

/**
 * 字体族标记（迁移自桌面端 Tydora `extensions/font-family.ts`）：
 * 语法 `{{Font|FontFamily|Text}}`，渲染为 `<span data-font="…" style="font-family: …">`。
 */
export const FontFamily = Mark.create({
  name: "fontFamily",

  addAttributes() {
    return {
      family: {
        default: null,
        parseHTML: (element) => parseFontFamilyFromElement(element),
        renderHTML: (attributes) => {
          if (!attributes.family) return {};
          return {
            "data-font": attributes.family,
            style: `font-family: ${attributes.family}`,
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: "span",
        getAttrs: (element) => {
          const family = parseFontFamilyFromElement(element as HTMLElement);
          return family ? null : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setFontFamily:
        (family: string) =>
        ({ commands }) =>
          commands.setMark(this.name, { family }),
      unsetFontFamily:
        () =>
        ({ commands }) =>
          commands.unsetMark(this.name),
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize: {
          open(_state: any, mark: any, parent: any, index: number) {
            const run = collectMarkRunText(parent, index, mark, 1);
            const family = decodeFontParam(stripCssImportant(mark.attrs.family ?? ""));
            if (!family) return "";
            if (templateUnsafeReason(run) || templateUnsafeReason(family)) {
              return fontHtmlTags(family)[0];
            }
            return `{{Font|${family}|`;
          },
          close(_state: any, mark: any, parent: any, index: number) {
            const run = collectMarkRunText(parent, index, mark, -1);
            const family = decodeFontParam(stripCssImportant(mark.attrs.family ?? ""));
            if (!family) return "";
            if (templateUnsafeReason(run) || templateUnsafeReason(family)) {
              return fontHtmlTags(family)[1];
            }
            return "}}";
          },
        },
        parse: {
          setup(markdownit: any) {
            registerTemplateRenderer("Font", (_match, inner) => {
              const { param, content } = splitFirstParam(inner);
              const family = decodeFontParam(param);
              if (!family || !content) return null;
              return fontTemplateHtml(family, content);
            });
            installTemplateRuleOnce(markdownit);
          },
        },
      },
    };
  },
});

export default FontFamily;
