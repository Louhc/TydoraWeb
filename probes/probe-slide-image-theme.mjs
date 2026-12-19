import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.TYDORA_SLIDES_BROWSER || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  args: ["--disable-gpu"], timeout: 12000, protocolTimeout: 15000,
});
try {
  const page = await browser.newPage();
  for (const target of ["static", "export"]) {
    if (target === "static") {
      await page.goto(process.argv[2] || "http://localhost:3082/wallet.html", { waitUntil: "domcontentloaded" });
    } else {
      const { style } = JSON.parse(await readFile("web/dist/slides-export-manifest.json", "utf8"));
      await page.goto("about:blank");
      await page.setContent('<main class="slides-shell"><div class="slide slide-has-image"><div class="slide-content slides-prose"><h1>Cover</h1></div></div></main>');
      await page.addStyleTag({ content: await readFile("web/dist/" + style, "utf8") });
    }
    for (const [theme, site, light] of [["light","dark",true],["dark","white",false],["auto","white",true],["auto","dark",false]]) {
      const result = await page.evaluate((theme, site) => {
        document.documentElement.dataset.theme = site;
        document.querySelector(".slides-shell").dataset.slidesTheme = theme;
        const content = document.querySelector(".slide-has-image .slide-content");
        return [getComputedStyle(content).color, getComputedStyle(content.querySelector("h1")).color, getComputedStyle(content).backgroundImage];
      }, theme, site);
      console.log(target, theme, site, result[1], result[2]);
      const color = light ? "rgb(0, 0, 0)" : "rgb(248, 250, 252)";
      assert.deepEqual(result.slice(0,2), [color,color]);
      assert.ok(result[2].includes(light ? "rgba(255, 255, 255, 0.88)" : "rgba(15, 23, 42, 0.88)"));
    }
  }
} finally {
  await browser.close();
}
