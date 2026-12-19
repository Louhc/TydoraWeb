import type { SlideLayout, SlideClassName } from "./slides-format";

export type BodyNode = string | {
  tag: string; attrs: Record<string, string>; children: BodyNode[]; image?: number;
};
export interface PrintSlide {
  index: number; layout: SlideLayout; className?: SlideClassName;
  background?: string | number; nodes: BodyNode[];
}
export interface Pixel { id: number; mime: string; bytes: string }
export interface PrintJob { theme: "light" | "dark"; slides: PrintSlide[]; images: Pixel[] }

export const bodyTags = new Set(("p div span h1 h2 h3 h4 h5 h6 ul ol li blockquote hr br strong b i em s del u " +
  "mark ruby rt sub sup table thead tbody tfoot tr th td caption pre code img a svg path line").split(" "));

// Only accept complete underline styles emitted by buildUnderlineCss after HTML sanitization.
const lineWidth = String.raw`\d+(?:\.\d+)?(?:px|em|rem)`;
const color = String.raw`(?:#[\da-f]{3,8}|rgba?\([\d., ]+\))`;
const plainColor = new RegExp(`^${color}$`, "i");
const lineColor = String.raw`(?:${color}|var\(--accent\))`;
const underlineBorder = new RegExp(
  String.raw`^border-bottom:(?:max\(3px, *${lineWidth}\) double|${lineWidth} (?:solid|dashed|dotted)) ${lineColor};padding-bottom:\.12em$`, "i",
);
const wavyUnderline = new RegExp(
  `^text-decoration-line:underline;text-decoration-style:wavy;text-decoration-color:${lineColor};` +
  String.raw`text-decoration-thickness:${lineWidth};text-underline-offset:\.18em;text-decoration-skip-ink:none$`, "i",
);

export function allowedAttr(name: string, value: string, math: boolean) {
  if (name === "data-template-error") return value === "true" || value === "";
  if (name === "class") return !/(?:^| )(?:slides?[- ]|slides?$|katex-mathml|katex-error)/.test(value) && /^[\w -]+$/.test(value) && (math || value.split(" ").every(c =>
    /^(?:md-[\w-]+|hljs[\w-]*|language-[\w-]+|wiki-link(?:-unresolved)?|code-block|table-scroll|tydora-math-[\w-]+|katex(-display)?)$/.test(c)));
  if (/^(?:colspan|rowspan|start)$/.test(name)) return /^[1-9]\d{0,2}$/.test(value);
  if (name === "alt") return true;
  if (name === "style" && (underlineBorder.test(value) || wavyUnderline.test(value))) return true;
  if (name === "style") return value.split(";").every(part => {
    if (!part) return true;
    const [key, v, extra] = part.split(":");
    if (!v || extra !== undefined) return false;
    if (/^(color|background-color|--hilite-bg)$/.test(key)) return plainColor.test(v);
    if (key === "text-align") return /^(left|center|right)$/.test(v);
    return math && /^(height|width|min-width|top|left|vertical-align|margin-(right|left)|padding-left|border-(?:top|bottom|right|left)-width|position)$/.test(key)
      && /^(relative|[-.\d]+(?:em|px|%)?)$/.test(v);
  });
  return math && (/^(width|height|viewBox|x1|x2|y1|y2|stroke-width)$/.test(name) && /^[\d .,%+-]+(?:em|px)?$/.test(value)
    || name === "preserveAspectRatio" && /^[a-z ]+$/i.test(value)
    || name === "d" && /^[a-z\d .,+\s-]+$/i.test(value));
}

function escape(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

// Input is a constrained tree, never a user-supplied document or CSS string.
export function frames(slides: PrintSlide[], images: Pixel[], links?: Map<BodyNode, string>) {
  const src = (id: number) => "data:" + images[id].mime + ";base64," + images[id].bytes;
  function render(node: BodyNode): string {
    if (typeof node === "string") return escape(node);
    const { tag, attrs, children, image } = node;
    let open = "<" + tag;
    for (const [key, value] of Object.entries(attrs)) open += " " + key + '="' + escape(value) + '"';
    if (image !== undefined) open += ' src="' + src(image) + '"';
    const href = links?.get(node);
    if (href) open += ' href="' + escape(href) + '" rel="noopener noreferrer" target="_blank"';
    return open + ">" + (["img", "hr", "br"].includes(tag) ? "" : children.map(render).join("") + "</" + tag + ">");
  }
  return slides.map(({ layout, className, background, nodes }) => {
    let classes = "slide slide-layout-" + layout;
    if (className) classes += " slide-class-" + className;
    let style = "";
    if (typeof background === "number") {
      classes += " slide-has-image";
      style = "background-image:url(" + src(background) + ")";
    } else if (background) {
      style = /^linear-gradient\(/i.test(background)
        ? "background-image:" + background
        : "background-color:" + background;
    }
    return '<section class="slide-frame"><article class="' + classes + '" style="' + escape(style)
      + '"><div class="slide-content slides-prose">' + nodes.map(render).join("") + "</div></article></section>";
  }).join("");
}

interface Face { family: string; weight: number; style: string; unicodeRange?: string; src: string }
export interface ExportManifest { version: string; style: string; fonts: Face[]; licenses?: { text: string }[] }

export async function inlineStyles(manifest: ExportManifest, slides: PrintSlide[], css: string,
  load: (src: string, pages: number[]) => Promise<string>, missing?: (pages: number[]) => void) {
  const pages = slides.map(slide => {
    const points = new Set<number>();
    let math = false;
    let code = false;
    function visit(node: BodyNode) {
      if (typeof node === "string") {
        for (const char of node) points.add(char.codePointAt(0)!);
      } else if (node.attrs.class === "katex") math = true;
      else {
        if (node.tag === "code") code = true;
        node.children.forEach(visit);
      }
    }
    slide.nodes.forEach(visit);
    return { points: [...points], math, code };
  });
  const coverage = new Set<number>();
  const needed = new Set(pages.flatMap(page => page.points));
  const selected = manifest.fonts.map(face => {
    const ranges = face.unicodeRange?.split(",").map(range => {
      const [a, b = a] = range.trim().slice(2).split("-");
      return [parseInt(a, 16), parseInt(b, 16)];
    });
    if (missing && ranges && face.family.startsWith("Noto Sans") && face.weight === 400) {
      for (const [a, b] of ranges) {
        for (let p = a; p <= b; p++) if (needed.has(p)) coverage.add(p);
      }
    }
    const uses = pages.flatMap(({ points, math, code }, i) => {
      if (face.family.startsWith("KaTeX")) return math ? [i + 1] : [];
      if (face.family === "Roboto Mono" && !code) return [];
      return points.some(p => !ranges || ranges.some(([a, b]) => p >= a && p <= b)) ? [i + 1] : [];
    });
    return { face, uses };
  });
  if (missing) {
    const absent = pages.flatMap(({ points }, i) => points.some(p =>
      !coverage.has(p) && !/[\s\p{Cf}\uFE00-\uFE0F]/u.test(String.fromCodePoint(p))) ? [i + 1] : []);
    if (absent.length) missing(absent);
  }
  const faces = await Promise.all(selected.map(async ({ face, uses }) => {
    if (!uses.length) return "";
    const data = await load(face.src, uses);
    return '@font-face{font-family:"' + face.family + '";font-weight:' + face.weight + ";font-style:" + face.style
      + (face.unicodeRange ? ";unicode-range:" + face.unicodeRange : "") + ";src:url(data:font/woff2;base64," + data + ")}";
  }));
  return css.replace(/@font-face\s*\{[^}]*\}/g, "") + faces.join("");
}
