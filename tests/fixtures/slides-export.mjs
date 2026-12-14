function sourceLine(markdown, text) {
  const line = markdown.split("\n").findIndex((candidate) => candidate === text);
  if (line < 0) throw new Error(`Fixture source line not found: ${text}`);
  return line + 1;
}

function expectedSlide(markdown, title, searchStrings = [], startLine = sourceLine(markdown, title)) {
  return {
    title,
    startLine,
    searchStrings,
  };
}

function deck(body, theme = "light") {
  return ["---", "type: slides", `theme: ${theme}`, "---", body].join("\n");
}

const single = deck("# 单页标题\n\n证明效率");

const three = deck(`# 开场

---

## 第二页

| $x$ | 说明 |
| --- | --- |
| $x^2$ | 日本語 |

---

## 结尾

\`\`\`text
---
\`\`\``, "auto");

const twentyPages = Array.from({ length: 20 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return { heading: `# 第 ${number} 页`, search: `slide-search-${number}` };
});
const twenty = deck(twentyPages.flatMap((page, index) => [
  page.heading,
  "",
  page.search,
  ...(index === twentyPages.length - 1 ? [] : ["---"]),
]).join("\n"));

const fourLayouts = deck(`# 封面

---
layout: center
class: lead
background: "#101827"
---
## 居中

---
layout: section
class: compact
background: "#334155"
---
## 章节

---
layout: default
---
## 普通`);

const emptyPages = deck(`---
# 第一页
---
---
# 第二页
---`);

const fenced = deck(`# 围栏

\`\`\`md
---
layout: center
---
\`\`\`

~~~~text
---
~~~~

---

# 下一页`);

const mixed = deck(`# 混合文字

この{{Ruby|漢字|かんじ}}を読む

{{Hilite|yellow|{{Color|red|{{Ruby|本体|ほんたい}}}}}}

| 证明效率 | Verifier Time |
| --- | --- |
| 日本語の例 | $O(N\\log N)$ |

\`\`\`js
const n = 42;
\`\`\`

$$
E = mc^2
$$`);

const pureImage = deck("# 纯图\n\n![架构示意图](/assets/fixtures/pure.png)");

const emptyDeck = deck("");

const invalidConfig = deck(`# 有效页

---
layout: diagonal
---
# 配置错误页`);

const mathError = deck("# 数学错误\n\n$\\def\\bad{$");

export const SLIDE_EXPORT_FIXTURES = Object.freeze({
  single: {
    markdown: single,
    slides: [expectedSlide(single, "# 单页标题", ["证明效率"])],
    warnings: [],
  },
  three: {
    markdown: three,
    slides: [
      expectedSlide(three, "# 开场"),
      expectedSlide(three, "## 第二页", ["日本語"], 8),
      expectedSlide(three, "## 结尾", ["---"], 16),
    ],
    warnings: [],
  },
  twenty: {
    markdown: twenty,
    slides: twentyPages.map((page) => expectedSlide(twenty, page.heading, [page.search])),
    warnings: [],
  },
  fourLayouts: {
    markdown: fourLayouts,
    slides: [
      { ...expectedSlide(fourLayouts, "# 封面"), layout: "cover", className: undefined },
      { ...expectedSlide(fourLayouts, "## 居中"), layout: "center", className: "lead", background: "#101827" },
      { ...expectedSlide(fourLayouts, "## 章节"), layout: "section", className: "compact", background: "#334155" },
      { ...expectedSlide(fourLayouts, "## 普通"), layout: "default", className: undefined },
    ],
    warnings: [],
  },
  emptyPages: {
    markdown: emptyPages,
    slides: [
      expectedSlide(emptyPages, "# 第一页"),
      expectedSlide(emptyPages, "# 第二页"),
    ],
    warnings: [5, 8, 10],
  },
  fenced: {
    markdown: fenced,
    slides: [
      expectedSlide(fenced, "# 围栏", ["layout: center"]),
      expectedSlide(fenced, "# 下一页", [], 18),
    ],
    warnings: [],
  },
  mixed: {
    markdown: mixed,
    slides: [expectedSlide(mixed, "# 混合文字", [
      "この漢字を読む",
      "证明效率",
      "日本語の例",
      "Verifier Time",
      "const n = 42",
    ])],
    warnings: [],
  },
  pureImage: {
    markdown: pureImage,
    slides: [expectedSlide(pureImage, "# 纯图")],
    warnings: [],
  },
  emptyDeck: {
    markdown: emptyDeck,
    slides: [],
    warnings: [5],
    error: "EMPTY_DECK",
  },
  invalidConfig: {
    markdown: invalidConfig,
    slides: [],
    error: "INVALID_CONFIG",
    line: sourceLine(invalidConfig, "layout: diagonal"),
  },
  mathError: {
    markdown: mathError,
    slides: [],
    error: "MATH_ERROR",
    line: sourceLine(mathError, "$\\def\\bad{$"),
  },
});

export const RUBY_SEARCH_FIXTURE = Object.freeze({
  source: "この{{Ruby|漢字|かんじ}}を読む",
  reading: "かんじ",
  copyText: "この漢字を読む",
});
