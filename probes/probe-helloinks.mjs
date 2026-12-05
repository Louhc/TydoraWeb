const h = await (await fetch("http://120.77.70.138:3081/hello.html?cb=" + Date.now())).text();
for (const pat of ['href="/edit/"', 'href="/dev/edit/"', 'href="/dev/', 'location.href=encodeURI(']) {
  let i = -1, n = 0;
  while ((i = h.indexOf(pat, i + 1)) >= 0 && n < 4) { console.log(pat, "@", i, JSON.stringify(h.slice(Math.max(0, i - 70), i + 40))); n++; }
  if (n === 0) console.log(pat, "none");
}
console.log("len", h.length, "v2count", (h.match(/tydora-blog-content/g) || []).length);
