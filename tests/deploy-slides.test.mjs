import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthService } from "../server/auth.mjs";
import { verifyInstance } from "../deploy/verify-instance.mjs";

test("demo verifier preserves admin access without exposing a login token", async t => {
  const rootDir = await mkdtemp(join(tmpdir(), "tydora-auth-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const adminTokenHash = createHash("sha256").update("sample-secret").digest("hex");
  const auth = await createAuthService({ rootDir, noAuth: true, adminTokenHash });
  assert.equal(await auth.verifyAdminToken("sample-secret"), true);
  assert.equal(await auth.verifyAdminToken(adminTokenHash), false);
  assert.equal(auth.verifyInstanceToken("sample-secret"), false);
  const prod = await createAuthService({ rootDir, adminTokenHash });
  assert.equal(await prod.verifyAdminToken("sample-secret"), false);
});

for (const prod of [true, false]) {
  test(`deployment gates ${prod ? "prod" : "demo"} and rejects false positives`, async () => {
    let fault;
    const request = async (url, options) => {
      assert.equal(options.redirect, "error");
      const token = options.headers.authorization;
      if (token) assert.equal(prod && token, "Bearer test");
      if (url.endsWith("/auth/status")) return Response.json({ authRequired: fault === "auth" ? !prod : prod });
      if (url.endsWith("/rebuild")) return Response.json({ ok: fault !== "build", rebuilt: 1, skipped: 0 });
      assert.ok(url.endsWith("/slides/pdf"));
      assert.ok(options.headers["x-client-version"]);
      if (prod && !token) return new Response(null, { status: fault === "public" ? 200 : 401 });
      assert.equal(JSON.parse(options.body).slides.length, 1);
      return new Response(fault === "body" ? "oops" : "%PDF-1.7\n%%EOF\n", {
        status: fault === "status" ? 503 : 200,
        headers: { "content-type": fault === "mime" ? "text/html" : "application/pdf" },
      });
    };
    const check = () => verifyInstance(prod ? "prod" : "demo", prod ? "test" : "", request);
    await check();
    for (fault of ["auth", "build", "status", "body", "mime", ...(prod ? ["public"] : [])]) {
      await assert.rejects(check);
    }
  });
}
