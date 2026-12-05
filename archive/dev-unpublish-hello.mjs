const r = await (await fetch("http://120.77.70.138:3081/dev/api/unpublish/hello", { method: "POST", headers: { "content-type": "application/json" } })).json();
const idx = await (await fetch("http://120.77.70.138:3081/dev/?cb=" + Date.now())).text();
const titles = [...idx.matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)].map((m) => m[2]);
console.log(JSON.stringify({ unpub: r, links: (idx.match(/<li><a href=/g) || []).length, titles }));
