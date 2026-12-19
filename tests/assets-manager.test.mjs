import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("assets manager API lists assets with usage references, guards in-use deletion and enforces Demo read-only", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-assets-mgr-"));
  const prod = await startBlogServer({
    rootDir: path.join(tmp, "prod-blog"),
    staticDir: path.join(tmp, "prod-static"),
    port: 0,
    noAuth: false,
    token: "prod-secret",
    buildId: "dev",
  });
  const demo = await startBlogServer({
    rootDir: path.join(tmp, "demo-blog"),
    staticDir: path.join(tmp, "demo-static"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const prodBase = `http://127.0.0.1:${prod.address().port}`;
    const prodToken = (await readFile(path.join(tmp, "prod-blog", "token"), "utf8")).trim();
    const authHeaders = { authorization: `Bearer ${prodToken}` };

    // 未登录拒绝列出
    const unauth = await fetch(`${prodBase}/api/assets`);
    assert.equal(unauth.status, 401);

    // 上传两张图片
    const up1 = await (await fetch(`${prodBase}/api/assets`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "image/png", "x-filename": "used.png" },
      body: PNG_1X1,
    })).json();
    const up2 = await (await fetch(`${prodBase}/api/assets`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "image/png", "x-filename": "unused.png" },
      body: PNG_1X1,
    })).json();
    assert.ok(up1.ok && up2.ok);

    // 创建引用第一张图片的笔记
    const cr = await fetch(`${prodBase}/api/notes`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ slug: "with-img", title: "含图笔记", md: `# 标题\n\n![图](${up1.url})\n` }),
    });
    assert.equal(cr.status, 201);

    // 列出资源并校验引用统计
    const listRes = await fetch(`${prodBase}/api/assets`, { headers: authHeaders });
    assert.equal(listRes.status, 200);
    const { assets } = await listRes.json();
    const a1 = assets.find((a) => a.name === up1.name);
    const a2 = assets.find((a) => a.name === up2.name);
    assert.deepEqual(a1?.usedBy, ["with-img"]);
    assert.deepEqual(a2?.usedBy, []);

    // 默认删除正在引用的资源应返回 409
    const delConflict = await fetch(`${prodBase}/api/assets/${encodeURIComponent(up1.name)}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(delConflict.status, 409);

    // 删除未引用资源成功
    const delUnused = await fetch(`${prodBase}/api/assets/${encodeURIComponent(up2.name)}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(delUnused.status, 200);

    // force=1 可强制删除已引用资源
    const delForced = await fetch(`${prodBase}/api/assets/${encodeURIComponent(up1.name)}?force=1`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(delForced.status, 200);

    // 路径穿越应返回 400
    const badPath = await fetch(`${prodBase}/api/assets/..%2Fmeta.json`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(badPath.status, 400);

    // Demo 访客上传后不可删除（403），验证管理员密钥签发会话 Cookie 后可删除（200）
    const demoBase = `http://127.0.0.1:${demo.address().port}/demo`;
    const demoUp = await (await fetch(`${demoBase}/api/assets`, {
      method: "POST",
      headers: { "content-type": "image/png", "x-filename": "demo.png" },
      body: PNG_1X1,
    })).json();
    const demoDel = await fetch(`${demoBase}/api/assets/${encodeURIComponent(demoUp.name)}`, {
      method: "DELETE",
    });
    assert.equal(demoDel.status, 403);

    const demoToken = (await readFile(path.join(tmp, "demo-blog", "token"), "utf8")).trim();
    const demoBadLogin = await fetch(`${demoBase}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong-token" }),
    });
    assert.equal(demoBadLogin.status, 401);

    const demoLogin = await fetch(`${demoBase}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: demoToken }),
    });
    assert.equal(demoLogin.status, 200);
    const demoLoginJson = await demoLogin.json();
    assert.equal(demoLoginJson.isAdmin, true);
    const setCookies = demoLogin.headers.getSetCookie ? demoLogin.headers.getSetCookie() : [];
    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");

    const statusAsAdmin = await (await fetch(`${demoBase}/api/auth/status`, {
      headers: { cookie: cookieHeader },
    })).json();
    assert.equal(statusAsAdmin.isAdmin, true);

    const demoAdminDel = await fetch(`${demoBase}/api/assets/${encodeURIComponent(demoUp.name)}`, {
      method: "DELETE",
      headers: { cookie: cookieHeader },
    });
    assert.equal(demoAdminDel.status, 200);
  } finally {
    await new Promise((resolve) => prod.close(resolve));
    await new Promise((resolve) => demo.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});
