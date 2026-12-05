const TOKEN = "4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f";
const md = [
  "# Hello Tydora Blog",
  "",
  "第一篇：由 Tydora 网页端编辑、存为 `.tydora`、渲染为静态页。",
  "",
  "## 行内模板",
  "",
  "- 下划线：{{Wavy|||波浪文字}}、{{Straight|red|2|直線}}",
  "- 颜色/高亮：{{Color|red|紅字}}、{{Hilite|yellow|黃底}}",
  "- 注音：{{Ruby|心構|こころがまえ}}",
  "- 行內數學：$\\frac12$、$q=(1-f)n$",
  "",
  "## 塊級數學",
  "",
  "$$tag \\leftarrow \\{0,1\\}^\\lambda$$",
  "",
  "> 支援 Markdown：標題、列表、代碼塊、表格、引用。",
  "",
].join("\n");
const r = await fetch("http://120.77.70.138:3081/api/notes/hello", {
  method: "PUT",
  headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
  body: JSON.stringify({ title: "Hello Tydora Blog", md }),
});
console.log("put", r.status, await r.text());
