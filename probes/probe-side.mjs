// 侧栏拖动/收起/边框点击 探针（迁自桌面 startSidebarPull 之验证）。
// 只动 localStorage tydora-dev-side（先备份后复原），不碰任何笔记。
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = async () => { await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() }); await sleep(8000); };
await send("Page.enable"); await send("Runtime.enable");
const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", ...extra });
const press = (x, y) => mouse("mousePressed", x, y, { buttons: 1, clickCount: 1 });
const move = (x, y) => mouse("mouseMoved", x, y, { buttons: 1 });
const release = (x, y) => mouse("mouseReleased", x, y, { buttons: 0, clickCount: 1 });
const drag = async (x0, y0, x1, y1, steps = 6) => { await press(x0, y0); for (let i = 1; i <= steps; i++) await move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); };
const W = (sel) => ev(`Math.round(document.querySelector("${sel}").getBoundingClientRect().width)`);
const cfg = () => ev(`localStorage.getItem("tydora-dev-side")`);
const center = (sel, dy = 300) => ev(`(() => { const r = document.querySelector("${sel}").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + ${dy} }; })()`);

await nav();
const sideBak = await cfg();
await ev(`localStorage.removeItem("tydora-dev-side")`);
await nav();
console.log("init", JSON.stringify({ lw: await W(".side-left"), rw: await W(".side-right"), grabL: await ev(`!!document.querySelector(".edge-grab.left")`), grabR: await ev(`!!document.querySelector(".edge-grab.right")`), cfg: await cfg() }));

// hover 提示线：grab 悬停 → 边框染主题色 + ::after 淡入
let p = await center(".edge-grab.left");
await mouse("mouseMoved", p.x, p.y);
await sleep(400);
console.log("hover-line", JSON.stringify(await ev(`(() => { const s = getComputedStyle(document.querySelector(".side-left")); const a = getComputedStyle(document.querySelector(".side-left"), "::after"); return { border: s.borderRightColor, line: a.opacity }; })()`)));

// 单击 grab（无位移）→ 收起；reveal 出现
await press(p.x, p.y); await release(p.x, p.y);
await sleep(500);
console.log("click-collapse", JSON.stringify({ lw: await W(".side-left"), reveal: await ev(`!!document.querySelector(".edge-reveal.left")`), cfg: await cfg() }));

// 单击 reveal → 展开到记忆宽度 240
p = await center(".edge-reveal.left");
await press(p.x, p.y); await release(p.x, p.y);
await sleep(500);
console.log("click-expand", JSON.stringify({ lw: await W(".side-left"), cfg: await cfg() }));

// 展开态往外拖 +80 → 320；拖动中 resizing 断过渡
p = await center(".edge-grab.left");
await drag(p.x, p.y, p.x + 80, p.y);
console.log("mid-drag", JSON.stringify(await ev(`(() => { const el = document.querySelector(".side-left"); const s = getComputedStyle(el); return { resizing: el.classList.contains("resizing"), dur: s.transitionDuration, w: Math.round(el.getBoundingClientRect().width) }; })()`)));
await release(p.x + 80, p.y);
await sleep(500);
console.log("drag-widen", JSON.stringify({ lw: await W(".side-left"), cfg: await cfg() }));

// 往里压到 <120 → 松手收起，记忆宽度 320 不丢；压到 <180 时 pushing-in 淡出
p = await center(".edge-grab.left");
await drag(p.x, p.y, p.x - 250, p.y);
console.log("pushing-in", await ev(`document.querySelector(".side-left").classList.contains("pushing-in")`));
await release(p.x - 250, p.y);
await sleep(500);
console.log("push-collapse", JSON.stringify({ lw: await W(".side-left"), cfg: await cfg() }));

// 折叠态拉出 +200 → 跟手展开，松手提交 200
p = await center(".edge-reveal.left");
await drag(p.x, p.y, p.x + 200, p.y);
console.log("pull-mid", JSON.stringify({ lw: await W(".side-left"), revealGone: await ev(`!document.querySelector(".edge-reveal.left")`) }));
await release(p.x + 200, p.y);
await sleep(500);
console.log("pull-commit", JSON.stringify({ lw: await W(".side-left"), cfg: await cfg() }));

// 折叠态只拉 +60（<120）→ 松手缩回，不提交
p = await center(".edge-grab.left");
await press(p.x, p.y); await release(p.x, p.y); // 先单击收起
await sleep(500);
p = await center(".edge-reveal.left");
await drag(p.x, p.y, p.x + 60, p.y);
await release(p.x + 60, p.y);
await sleep(500);
console.log("pull-insufficient", JSON.stringify({ lw: await W(".side-left"), cfg: await cfg() }));

// 右栏镜像：往左拖 -60 = 变宽 280→340
p = await center(".edge-grab.right");
await drag(p.x, p.y, p.x - 60, p.y);
await release(p.x - 60, p.y);
await sleep(500);
console.log("right-widen", JSON.stringify({ rw: await W(".side-right"), cfg: await cfg() }));
// 右栏单击收起 → 单击展开回 340
p = await center(".edge-grab.right");
await press(p.x, p.y); await release(p.x, p.y);
await sleep(500);
const rCollapsed = await W(".side-right");
p = await center(".edge-reveal.right");
await press(p.x, p.y); await release(p.x, p.y);
await sleep(500);
console.log("right-click-toggle", JSON.stringify({ collapsed: rCollapsed, expanded: await W(".side-right") }));

// 重载后布局记忆仍在（左收起 lw=200，右 340）
await nav();
console.log("reload-memory", JSON.stringify({ lw: await W(".side-left"), rw: await W(".side-right"), cfg: await cfg() }));

// 复原用户原有布局记忆
await ev(sideBak === null ? `localStorage.removeItem("tydora-dev-side")` : `localStorage.setItem("tydora-dev-side", ${JSON.stringify(sideBak)})`);
await nav();
console.log("restored", await cfg());
console.log("errs", JSON.stringify(errs.slice(0, 3)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
