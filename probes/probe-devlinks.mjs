const B = "http://120.77.70.138:3081";
for (const u of ["/dev/", "/dev/" + encodeURIComponent("格式总览") + ".html", "/dev/archive.html", "/dev/about.html"]) {
  const h = await (await fetch(B + u + "?cb=" + Date.now())).text();
  const hrefs = [...h.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  const onclicks = [...h.matchAll(/location\.href=encodeURI\('([^']+)'\)/g)].map((m) => m[1]);
  const bad = [...hrefs, ...onclicks].filter((x) => x.startsWith("/") && !x.startsWith("/dev/"));
  console.log(u, "links", hrefs.length + onclicks.length, "bad", JSON.stringify(bad.slice(0, 6)));
}
