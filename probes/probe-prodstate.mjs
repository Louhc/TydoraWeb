const B = "http://120.77.70.138:3081";
const idx = await (await fetch(B + "/?cb=" + Date.now())).text();
console.log("prod-index-cards", (idx.match(/<article /g) || []).length, "v2", idx.includes("search-overlay"));
const notes = await (await fetch(B + "/api/notes", { headers: { authorization: "Bearer 4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f" } })).json();
console.log("notes", Array.isArray(notes) ? notes.length : notes, "published", Array.isArray(notes) ? notes.filter((n) => n.published).length : "-");
const arch = await (await fetch(B + "/archive.html?cb=" + Date.now())).text();
console.log("archive-links", (arch.match(/<li><a /g) || []).length);
