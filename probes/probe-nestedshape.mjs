const h = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now())).text();
const i = h.indexOf('<div class="tydora-blog-content">');
console.log("outer-content-start", JSON.stringify(h.slice(i + 33, i + 33 + 220)));
const j = h.indexOf('<div class="tydora-blog-content">', i + 10);
console.log("second-marker@", j, JSON.stringify(h.slice(j - 120, j + 60)));
