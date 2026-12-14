import { printPdf } from "../server/slides/print-pdf.mjs";
import { chromeVersion } from "../server/slides/browser.mjs";

if (process.getuid?.() === 0) throw Error("请使用非特权服务账号执行打印预检");
const bytes = await printPdf({
  theme: "light", images: [], slides: [{ index: 0, layout: "default", nodes: [
    { tag: "p", attrs: {}, children: ["中文 日本語 この", { tag: "ruby", attrs: {}, children: [
      "漢字", { tag: "rt", attrs: {}, children: ["かんじ"] },
    ] }, "を読む"] },
  ] }],
}, { requiredVersion: chromeVersion });
console.log("PASS", chromeVersion, "sandboxed offline CJK PDF", bytes.length);
