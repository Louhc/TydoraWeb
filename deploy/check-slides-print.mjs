import { readFile } from "node:fs/promises";
import { remotePdf } from "../server/slides/print-client.mjs";
import { printPdf } from "../server/slides/print-pdf.mjs";
import { chromeVersion } from "../server/slides/browser.mjs";
import { smokeJob } from "./slides-smoke-job.mjs";

if (process.getuid?.() === 0) throw Error("请使用非特权服务账号执行打印预检");
const { buildId } = JSON.parse(await readFile(new URL("../server/dist/build-id.json", import.meta.url), "utf8"));
if (!buildId || buildId === "dev") throw Error("请先执行完整生产构建");
const timings = {};
const bytes = process.argv.includes("--shared")
  ? await remotePdf("/run/tydora-print/worker.sock", smokeJob, { buildId, timings, signal: AbortSignal.timeout(35000) })
  : await printPdf(smokeJob, { requiredVersion: chromeVersion, buildId, timings });
console.log("Print timings (ms)", timings);
console.log("PASS", chromeVersion, "sandboxed offline CJK PDF", bytes.length);
