for (const s of ["格式总览", "日语与排版示例", "tydora格式与dev工作流"]) {
  const h = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent(s) + ".html?cb=" + Date.now())).text();
  console.log(s, "v2count", (h.match(/tydora-blog-content/g) || []).length, "len", h.length);
}
