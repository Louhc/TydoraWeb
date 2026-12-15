import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorker } from "../server/slides/print-worker.mjs";
import { remotePdf } from "../server/slides/print-client.mjs";
import { createPrintRuntime } from "../server/slides/print-pdf.mjs";
import { chromeVersion } from "../server/slides/browser.mjs";
import { smokeJob } from "../deploy/slides-smoke-job.mjs";

function harness() {
  const events = [];
  let count = 0;
  let responsive = true;
  const runtime = createPrintRuntime(async () => {
    responsive = true;
    const id = ++count;
    events.push("launch" + id);
    return {
      id, connected: true, version: async () => {
        if (!responsive) throw Error("unresponsive");
        return "Chrome/" + chromeVersion;
      },
      close: async () => events.push("stop" + id),
      process: () => ({ kill: () => events.push("kill" + id) }),
      createBrowserContext: async () => {
        events.push("context");
        return { close: async () => events.push("dispose") };
      },
    };
  }, Infinity);
  return { runtime, events, hang: () => { responsive = false; } };
}

test("print runtime isolates contexts, recovers after abort and closes on shutdown", async () => {
  const { runtime, events } = harness();
  const run = (controller, fn) => runtime.withBrowser(controller.signal, 500, fn);
  const first = new AbortController();
  await run(first, async () => {});
  first.abort();
  const second = new AbortController();
  await run(second, async (_, browser, warm) => {
    assert.equal(warm, true);
    second.abort();
  });
  await run(new AbortController(), async (_, browser) => assert.equal(browser.id, 2));
  await runtime.close();
  assert.deepEqual(events, ["launch1", "context", "dispose", "context", "kill1", "dispose",
    "stop1", "launch2", "context", "dispose", "stop2"]);
});

test("shared printer keeps healthy Chrome across instances and recovers only after failure", async t => {
  const { runtime, events, hang } = harness();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const worker = createWorker("build", runtime, (job, { signal, timings }) =>
    runtime.withBrowser(signal, 1000, async (_, browser) => {
      if (job.name === "prod") {
        entered.resolve();
        await release.promise;
      }
      if (job.name === "overflow") throw Object.assign(Error(), { code: "PDF_OVERFLOW", status: 422, page: 2 });
      timings.warm = 1;
      return Buffer.from("%PDF-" + job.name + browser.id + "%%EOF");
    }));
  const name = "tydora-" + randomUUID();
  const path = process.platform === "win32" ? "\\\\.\\pipe\\" + name : join(tmpdir(), name);
  worker.server.listen(path);
  await once(worker.server, "listening");
  t.after(async () => {
    release.resolve();
    worker.server.close();
    await worker.close();
  });
  await worker.recover();
  const request = (name, buildId = "build") => remotePdf(path, { name }, {
    instance: name, buildId, timings: {}, signal: AbortSignal.timeout(5000),
  });
  await assert.rejects(request("demo", "wrong"), { status: 503 });
  const first = request("prod");
  await Promise.race([entered.promise, first]);
  await assert.rejects(request("prod"), { status: 503 });
  const check = worker.recover();
  const second = request("demo");
  assert(!events.includes("stop1"));
  release.resolve();
  assert.equal(String(await first), "%PDF-prod1%%EOF");
  await check;
  assert.equal(String(await second), "%PDF-demo1%%EOF");
  await worker.recover();
  assert(!events.includes("stop1"));
  hang();
  await worker.recover();
  assert.equal(events.filter(event => event === "stop1").length, 1);
  await assert.rejects(request("overflow"), { status: 422, code: "PDF_OVERFLOW", page: 2 });
  assert.equal(String(await request("demo")), "%PDF-demo2%%EOF");
  assert.equal(events.filter(e => e === "context").length, events.filter(e => e === "dispose").length);
});

test("cached font styles preserve output and reject mismatched builds", async () => {
  const { runtime } = harness();
  const css = await runtime.stylesFor(smokeJob.slides);
  assert.match(css, /data:font\/woff2;base64,/);
  assert.equal(await runtime.stylesFor(smokeJob.slides), css);
  await assert.rejects(runtime.stylesFor(smokeJob.slides, "invalid-build"), { code: "PRINT_VERSION" });
});
