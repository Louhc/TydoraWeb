import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";
import {
  FILENAME_TOO_LONG_MESSAGE,
  FS_NAME_MAX_BYTES,
  MAX_DIR_SEGMENT_BYTES,
  MAX_DOC_SEGMENT_BYTES,
  MAX_SLUG_TOTAL_BYTES,
  TYDORA_EXT_BYTES,
  isValidFolderPath,
  isValidSlug,
  utf8ByteLength,
  validateSlug,
} from "../server/dist/shared.mjs";

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-utf8-path-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("P2-5: validateSlug enforces exact UTF-8 byte boundaries for Chinese, Emoji, English, multi-level dirs, .tydora overhead, reserved names, and traversal", () => {
  assert.equal(FS_NAME_MAX_BYTES, 255);
  assert.equal(TYDORA_EXT_BYTES, 7);
  assert.equal(MAX_DOC_SEGMENT_BYTES, 248);
  assert.equal(MAX_DIR_SEGMENT_BYTES, 255);

  // 1. 英文精确边界：248 字节刚好通过（+ .tydora = 255），249 字节（+ .tydora = 256）超限 1 字节被拒
  const exactAsciiDoc = "a".repeat(248);
  const overByOneAsciiDoc = "a".repeat(249);
  assert.equal(utf8ByteLength(exactAsciiDoc) + TYDORA_EXT_BYTES, 255);
  assert.equal(isValidSlug(exactAsciiDoc), true);
  const overOneRes = validateSlug(overByOneAsciiDoc, { kind: "doc" });
  assert.equal(overOneRes.valid, false);
  assert.equal(overOneRes.code, "filename_too_long");
  assert.equal(overOneRes.message, FILENAME_TOO_LONG_MESSAGE);

  // 2. 目录组件精确边界：255 字节刚好通过，256 字节超限 1 字节被拒
  const exactAsciiDir = "d".repeat(255);
  const overByOneDir = "d".repeat(256);
  assert.equal(isValidFolderPath(exactAsciiDir), true);
  const overDirRes = validateSlug(overByOneDir, { kind: "folder" });
  assert.equal(overDirRes.valid, false);
  assert.equal(overDirRes.code, "component_too_long");
  assert.equal(overDirRes.message, FILENAME_TOO_LONG_MESSAGE);

  // 3. 长中文文件名（每个汉字 3 字节 UTF-8）：82 字 = 246B (+7=253B) 通过；82 字 + 'ab' = 248B (+7=255B) 通过；82 字 + 'abc' = 249B (+7=256B) 与 83 字 = 249B 被拒
  const zh82 = "汉".repeat(82);
  const zh82Plus2 = `${zh82}ab`;
  const zh82Plus3 = `${zh82}abc`;
  const zh83 = "汉".repeat(83);
  assert.equal(utf8ByteLength(zh82Plus2) + TYDORA_EXT_BYTES, 255);
  assert.equal(utf8ByteLength(zh82Plus3) + TYDORA_EXT_BYTES, 256);
  assert.equal(isValidSlug(zh82), true);
  assert.equal(isValidSlug(zh82Plus2), true);
  assert.equal(isValidSlug(zh82Plus3), false);
  assert.equal(validateSlug(zh83, { kind: "doc" }).code, "filename_too_long");

  // 4. Emoji 文件名（每个 4 字节 UTF-8）：62 个 = 248B (+7=255B) 通过；63 个 = 252B (+7=259B) 被拒
  const emoji62 = "😀".repeat(62);
  const emoji63 = "😀".repeat(63);
  assert.equal(utf8ByteLength(emoji62), 248);
  assert.equal(isValidSlug(emoji62), true);
  assert.equal(validateSlug(emoji63, { kind: "doc" }).code, "filename_too_long");

  // 5. 多级目录与相对总路径字节上限（MAX_SLUG_TOTAL_BYTES = 1024）
  const deepValid = `${"目录".repeat(30)}/${"子层".repeat(30)}/${"笔记".repeat(30)}`; // ~540 bytes
  assert.equal(isValidSlug(deepValid), true);
  const tooDeepTotal = Array.from({ length: 6 }, (_, i) => `dir${i}-${"x".repeat(200)}`).join("/");
  assert.ok(utf8ByteLength(tooDeepTotal) > MAX_SLUG_TOTAL_BYTES);
  assert.equal(validateSlug(tooDeepTotal, { kind: "doc" }).code, "path_too_long");

  // 6. 路径遍历、非法分隔符、控制字符、系统保留名全部拒绝
  const illegalCases = [
    "",
    "../secret",
    "a/../b",
    "./note",
    "a/./b",
    "/leading",
    "trailing/",
    "a//b",
    "a\\b",
    "Neo and SuperNeo: Post-quantum folding",
    "a*b",
    "a?b",
    'a"b',
    "a<b>c",
    "a|b",
    "bad\x00null",
    "bad\nline",
    "bad\x1fctrl",
    "bad\x7fdel",
    "CON",
    "dir/NUL",
    "COM1.txt",
    "lpt9",
  ];
  for (const bad of illegalCases) {
    assert.equal(isValidSlug(bad), false, `expected invalid slug: ${JSON.stringify(bad)}`);
    assert.equal(isValidFolderPath(bad), false, `expected invalid folder: ${JSON.stringify(bad)}`);
  }
});

test("P2-5: Server API creates exact-limit UTF-8 Chinese/Emoji/ASCII notes on disk and rejects over-limit paths with friendly 400", async () => {
  const env = await createTempEnv();
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;

    // 1. 刚好在 UTF-8 限制内的中文、Emoji、英文文件名可成功落盘并读回（不触发 writeAtomic ENAMETOOLONG）
    const okSlugs = [
      "汉".repeat(82), // 246B + 7 = 253B
      "😀".repeat(62), // 248B + 7 = 255B
      "k".repeat(248), // 248B + 7 = 255B
      `多级/${"中".repeat(40)}/${"文".repeat(40)}`,
    ];

    for (const slug of okSlugs) {
      const createRes = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, title: "边界测试", md: `body for ${slug.slice(0, 8)}` }),
      });
      assert.equal(createRes.status, 201, `expected 201 for valid UTF-8 slug (bytes=${utf8ByteLength(slug)})`);
      const encoded = slug.split("/").map(encodeURIComponent).join("/");
      const getRes = await fetch(`${base}/api/notes/${encoded}`);
      assert.equal(getRes.status, 200);
    }

    // 2. 超过限制 1 字节的英文/中文/Emoji 文件名与目录名在访问文件系统前友好返回 400（绝不泄漏 ENAMETOOLONG）
    const badDocSlugs = [
      "k".repeat(249), // 加 .tydora 为 256B
      "汉".repeat(83), // 249B + 7 = 256B
      "😀".repeat(63), // 252B + 7 = 259B
      `${"目".repeat(86)}/ok`, // 中间目录 258B > 255B
    ];
    for (const slug of badDocSlugs) {
      const res = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, title: "超长测试", md: "x" }),
      });
      assert.equal(res.status, 400, `expected 400 for over-limit slug (bytes=${utf8ByteLength(slug)})`);
      const body = await res.json();
      assert.equal(body.error, "filename_too_long");
      assert.equal(body.message, FILENAME_TOO_LONG_MESSAGE);
      assert.doesNotMatch(JSON.stringify(body), /ENAMETOOLONG/);
    }

    // 3. 超长目录创建返回友好 400
    const badFolderRes = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dir: "录".repeat(86) }), // 258B > 255B
    });
    assert.equal(badFolderRes.status, 400);
    const badFolderBody = await badFolderRes.json();
    assert.equal(badFolderBody.error, "filename_too_long");
    assert.equal(badFolderBody.message, FILENAME_TOO_LONG_MESSAGE);

    // 4. 文件夹重命名若导致子文章相对总路径超过 MAX_SLUG_TOTAL_BYTES，须在写盘前返回友好 400
    const srcDir = `s/${"a".repeat(200)}/${"b".repeat(200)}`;
    const childSlug = `${srcDir}/${"c".repeat(200)}`;
    const cRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: childSlug, title: "深层文章", md: "deep" }),
    });
    assert.equal(cRes.status, 201);
    const cookie = cRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    const longDstDir = `${"p".repeat(200)}/${"q".repeat(200)}/${"r".repeat(200)}/${"t".repeat(200)}`; // 803B; + /a*200/b*200/c*200 > 1024B
    const moveRes = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ from: "s", to: longDstDir }),
    });
    assert.equal(moveRes.status, 400);
    const moveBody = await moveRes.json();
    assert.equal(moveBody.error, "filename_too_long");
    assert.equal(moveBody.message, FILENAME_TOO_LONG_MESSAGE);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
