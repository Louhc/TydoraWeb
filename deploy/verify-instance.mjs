import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { smokeJob } from "./slides-smoke-job.mjs";

export async function verifyInstance(name, token, request = fetch) {
  const prod = name === "prod";
  if ((!prod && name !== "demo") || prod !== Boolean(token)) throw Error("Invalid instance or token");
  const api = "http://127.0.0.1:" + (prod ? 3082 : 3083) + "/api/";
  const { buildId } = JSON.parse(await readFile(new URL("../server/dist/build-id.json", import.meta.url), "utf8"));
  if (!buildId) throw Error("Missing build ID");
  async function call(path, expected, authenticated = false) {
    const pdf = path === "slides/pdf";
    const response = await request(api + path, {
      method: path === "auth/status" ? "GET" : "POST",
      redirect: "error", signal: AbortSignal.timeout(pdf ? 40000 : 120000),
      headers: {
        ...(pdf && { "content-type": "application/json", "x-client-version": buildId }),
        ...(authenticated && prod && { authorization: "Bearer " + token }),
      },
      body: pdf ? JSON.stringify(smokeJob) : undefined,
    });
    if (response.status !== expected) throw Error(name + " " + path + " HTTP " + response.status);
    return response;
  }
  const auth = await (await call("auth/status", 200)).json();
  if (auth.authRequired !== prod) throw Error(name + " unexpected auth mode");
  if (prod) await (await call("slides/pdf", 401)).arrayBuffer();
  const result = await (await call("rebuild", 200, true)).json();
  if (result.ok !== true || !Number.isInteger(result.rebuilt) || result.skipped !== 0)
    throw Error(name + " incomplete rebuild, skipped=" + result.skipped);
  console.log(name, "authRequired", prod, "rebuilt", result.rebuilt);
  const response = await call("slides/pdf", 200, true);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (response.headers.get("content-type")?.split(";")[0] !== "application/pdf" ||
      !bytes.toString("ascii", 0, 5).startsWith("%PDF-") || !bytes.subarray(-1024).includes("%%EOF"))
    throw Error(name + " invalid PDF");
  console.log(name, "PASS PDF", bytes.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  const token = name === "prod" ? (await readFile("/var/lib/tydora/prod/token", "utf8")).trim() : "";
  await verifyInstance(name, token);
}
