const h = await (await fetch("http://120.77.70.138:3081/hello.html?cb=" + Date.now())).text();
const m = [...h.matchAll(/href="(\/dev\/[^"]*)"/g)].map((x) => x[1]);
console.log(JSON.stringify(m));
const i = h.indexOf(m[0] || "zzz");
console.log(JSON.stringify(h.slice(Math.max(0, i - 160), i + 80)));
