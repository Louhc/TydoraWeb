// Run after npm run build. Only the port is redirected to a temporary local service.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startBlogServer } from "../server/index.mjs";
import { verifyInstance } from "../deploy/verify-instance.mjs";

for (const name of ["prod", "demo"]) {
  const tmp = await mkdtemp(join(tmpdir(), "tydora-print-check-"));
  const rootDir = join(tmp, "blog");
  const demo = name === "demo";
  let server;
  try {
    server = await startBlogServer({
      rootDir, staticDir: join(tmp, "static"), port: 0, host: "127.0.0.1",
      noAuth: demo, basePath: demo ? "/demo" : "", adminTokenFile: "",
    });
    const token = demo ? "" : (await readFile(join(rootDir, "token"), "utf8")).trim();
    await verifyInstance(name, token, (url, options) => {
      const dest = new URL(url);
      dest.port = String(server.address().port);
      return fetch(dest, options);
    });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
}
