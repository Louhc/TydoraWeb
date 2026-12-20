import http from "node:http";
import { chmod, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readUtf8Body } from "../http-utils.mjs";
import { chromeVersion } from "./browser.mjs";
import { createPrintRuntime, printDocumentPdf, printPdf } from "./print-pdf.mjs";

// Run health checks on the same queue as print jobs, never inside an active job.
export function createWorker(buildId, runtime = createPrintRuntime(undefined, Infinity), print = printPdf) {
  let tail = Promise.resolve();
  let pending = 0;
  function enqueue(task) {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
  }
  function warm() {
    return runtime.withBrowser(AbortSignal.timeout(30_000), 30_000, async (_, browser) => {
      if ((await browser.version()).split("/")[1] !== chromeVersion) throw Error("PRINT_VERSION");
    });
  }
  const server = http.createServer({ requestTimeout: 30_000 }, async (req, res) => {
    const fail = (status, code, page) => {
      req.resume();
      if (!res.destroyed) res.writeHead(status).end(JSON.stringify({ code, page }));
    };
    if (req.method !== "POST" || (req.url !== "/print" && req.url !== "/print-doc") || req.headers["x-build"] !== buildId)
      return fail(503, "PRINT_VERSION");
    const isDocPrint = req.url === "/print-doc";
    if (pending >= 2) return fail(503, "PRINT_UNAVAILABLE");
    pending++;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    try {
      const job = JSON.parse(await readUtf8Body(req, 24 * 1024 * 1024));
      const start = performance.now();
      const timings = {};
      const bytes = await enqueue(async () => {
        signal.throwIfAborted();
        timings.queue = performance.now() - start;
        return isDocPrint
          ? printDocumentPdf(job, { runtime, signal, timings, requiredVersion: chromeVersion })
          : print(job, { runtime, signal, buildId, timings, requiredVersion: chromeVersion });
      });
      if (!res.destroyed) res.writeHead(200, {
        "content-type": "application/pdf", "content-length": bytes.length,
        "x-print-times": JSON.stringify(timings),
      }).end(bytes);
    } catch (error) {
      if (signal.aborted) fail(504, "PRINT_TIMEOUT");
      else if (error.status) fail(error.status, error.code, error.page);
      else fail(error.code === "BODY_TOO_LARGE" ? 413 : 503, "PRINT_UNAVAILABLE");
    } finally { pending--; }
  });
  const recover = () => enqueue(async () => {
    if (await runtime.healthy()) return;
    await runtime.close();
    await warm();
  });
  return { server, recover, close: () => enqueue(() => runtime.close()) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.getuid?.()) throw Error("Use the dedicated non-root print account");
  const { buildId } = JSON.parse(await readFile(new URL("../dist/build-id.json", import.meta.url), "utf8"));
  if (!buildId || buildId === "dev") throw Error("Production build required");
  const worker = createWorker(buildId);
  await worker.recover();
  const socket = "/run/tydora-print/worker.sock";
  worker.server.listen(socket, async () => {
    await chmod(socket, 0o660);
    console.log("Shared print worker ready", buildId);
  });
  const health = setInterval(() => worker.recover().catch(() => process.exit(1)), 30_000);
  process.once("SIGTERM", () => {
    clearInterval(health);
    worker.server.close(() => void worker.close());
  });
}
