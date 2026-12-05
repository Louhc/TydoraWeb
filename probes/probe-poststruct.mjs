const h = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now())).text();
console.log(JSON.stringify({
  tocAside: h.includes("目录"),
  tocLinks: (h.match(/href="#toc-/g) || []).length,
  exportHeader: h.includes("export-app-header"),
  h1Count: (h.match(/<h1/g) || []).length,
}));
