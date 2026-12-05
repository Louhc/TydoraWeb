import fs from "node:fs";
const base = "http://120.77.70.138:3081/dev/api/notes/";
const list = await fetch(base).then((r) => r.json());
const n = list.find((x) => x.title.includes("日语与排版"));
const d = await fetch(base + encodeURIComponent(n.slug)).then((r) => r.json());
fs.writeFileSync(process.env.TEMP + "/ry-backup-before-clean.md", d.md);
const cleaned = d.md.replace(/(?:\\\[\\\[日语)+$/, "");
console.log("removed-chars", d.md.length - cleaned.length);
if (cleaned !== d.md) {
  const put = await fetch(base + encodeURIComponent(n.slug), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: n.title, md: cleaned }) });
  console.log("put", put.status);
}
const after = await fetch(base + encodeURIComponent(n.slug)).then((r) => r.json());
console.log("tail-after", JSON.stringify(after.md.slice(-60)));
