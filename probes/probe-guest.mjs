// 游客權限驗證：只读三篇拒寫/拒刪；游客僅能寫/刪自己新建的篇。
const B = "http://120.77.70.138:3081/dev/api";
const H = (g) => ({ "content-type": "application/json", "x-guest-id": g });
const j = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const out = {};
out.putProtected = await j(await fetch(B + "/notes/" + encodeURIComponent("格式总览"), { method: "PUT", headers: H("guest-A"), body: JSON.stringify({ title: "x", md: "hack" }) }));
out.delProtected = await j(await fetch(B + "/notes/" + encodeURIComponent("格式总览"), { method: "DELETE", headers: H("guest-A") }));
out.pubProtected = await j(await fetch(B + "/publish", { method: "POST", headers: H("guest-A"), body: JSON.stringify({ slug: "格式总览", html: "<p>x</p>" }) }));
out.createA = await j(await fetch(B + "/notes/" + encodeURIComponent("游客甲的草稿"), { method: "PUT", headers: H("guest-A"), body: JSON.stringify({ title: "游客甲的草稿", md: "# 甲\n" }) }));
out.updateA = await j(await fetch(B + "/notes/" + encodeURIComponent("游客甲的草稿"), { method: "PUT", headers: H("guest-A"), body: JSON.stringify({ title: "游客甲的草稿", md: "# 甲改\n" }) }));
out.updateB = await j(await fetch(B + "/notes/" + encodeURIComponent("游客甲的草稿"), { method: "PUT", headers: H("guest-B"), body: JSON.stringify({ title: "x", md: "hack" }) }));
out.delB = await j(await fetch(B + "/notes/" + encodeURIComponent("游客甲的草稿"), { method: "DELETE", headers: H("guest-B") }));
out.delA = await j(await fetch(B + "/notes/" + encodeURIComponent("游客甲的草稿"), { method: "DELETE", headers: H("guest-A") }));
const list = await (await fetch(B + "/notes")).json();
out.devNow = list.map((n) => ({ slug: n.slug, protected: n.protected, owner: n.owner }));
const prod = await (await fetch("http://120.77.70.138:3081/api/notes", { headers: { authorization: "Bearer 4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f" } })).json();
out.prodCount = prod.length;
console.log(JSON.stringify(out, null, 1));
