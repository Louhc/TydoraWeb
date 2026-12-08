import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { build } from "esbuild";

const REPO_ROOT = process.cwd();

async function loadToggleModule() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-tag-toggle-test-"));
  const outfile = path.join(tmp, "toggle.mjs");
  await build({
    entryPoints: [path.join(REPO_ROOT, "web", "utils", "markdownTagToggle.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node18",
    alias: {
      "@shared": path.join(REPO_ROOT, "shared"),
    },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { tmp, toggleMarkdownTag: mod.toggleMarkdownTag };
}

test("toggleMarkdownTag adds, groups on tag line, removes cleanly, and protects code/templates/subtags", async () => {
  const { tmp, toggleMarkdownTag } = await loadToggleModule();
  try {
    // 1. 普通文档追加标签与同行合并
    const r1 = toggleMarkdownTag("# 标题\n\n一段正文。", "前端");
    assert.equal(r1.added, true);
    assert.equal(r1.changed, true);
    assert.equal(r1.md, "# 标题\n\n一段正文。\n\n#前端");

    const r2 = toggleMarkdownTag(r1.md, "React");
    assert.equal(r2.added, true);
    assert.equal(r2.md, "# 标题\n\n一段正文。\n\n#前端 #React");

    // 2. 移除其中一个标签，保留另一个
    const r3 = toggleMarkdownTag(r2.md, "前端");
    assert.equal(r3.added, false);
    assert.equal(r3.md, "# 标题\n\n一段正文。\n\n#React");

    // 3. 移除最后一个纯标签行，无残留空行
    const r4 = toggleMarkdownTag(r3.md, "React");
    assert.equal(r4.added, false);
    assert.equal(r4.md, "# 标题\n\n一段正文。");

    // 4. 保护代码块、行内代码、模板色值与子标签 #AI/Agent
    const complex = [
      "正文含 #AI 与 #AI/Agent 以及 `行内 #AI` 与 {{Color|red|红字}}。",
      "",
      "```md",
      "#AI 不应被移除",
      "```",
    ].join("\n");
    const r5 = toggleMarkdownTag(complex, "AI");
    assert.equal(r5.added, false);
    assert.match(r5.md, /#AI\/Agent/);
    assert.match(r5.md, /`行内 #AI`/);
    assert.match(r5.md, /```md\n#AI 不应被移除\n```/);
    assert.doesNotMatch(r5.md, /正文含 #AI 与/);

    // 5. Frontmatter 中的 tags 同样可移除
    const withFm = "---\ntitle: 测试\ntags: [日记, 随笔]\n---\n\n正文内容";
    const r6 = toggleMarkdownTag(withFm, "日记");
    assert.equal(r6.added, false);
    assert.match(r6.md, /tags: \[随笔\]/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
