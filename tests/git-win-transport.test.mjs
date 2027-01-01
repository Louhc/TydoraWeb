import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  FLUSH_PKT,
  ByteStreamReader,
  NonRetryableError,
  assertPushReport,
  buildBundleV3Buffer,
  buildShimCmdContent,
  createVerifiedBundleSync,
  decodeChunked,
  encodeReceivePackCommand,
  killProcessTree,
  mergeEnvWithoutProxy,
  parseAdvertisementPackets,
  parseHttpMessage,
  parseInnerStatusLines,
  parseRemoteSshUrl,
  parseYamlScalarLine,
  pktLine,
  readOnePkt,
  selectAliveLeafNodes,
} from "../scripts/git-win-transport.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("../scripts/git-win-transport.mjs", import.meta.url));

function realGitPath() {
  const r = spawnSync("where.exe", ["git"], { encoding: "utf8" });
  const first = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).find((s) => s.toLowerCase().endsWith("git.exe"));
  assert(first, "未找到 git.exe");
  return first;
}

function runGit(realGit, cwd, args) {
  const r = spawnSync(realGit, args, { cwd, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 0, `git ${args.join(" ")} 失败：${r.stderr || r.stdout}`);
  return String(r.stdout).trim();
}

test("pkt-line encode/read and receive-pack command header", () => {
  const p = pktLine("hello\n");
  assert.equal(p.toString("ascii"), "000ahello\n");
  assert.deepEqual(readOnePkt(p), { next: p.length, payload: p.subarray(4), flush: false });
  assert.equal(readOnePkt(p.subarray(0, 3)), null);
  assert.throws(() => readOnePkt(Buffer.from("zzzzbad")), /非法 pkt-line/);

  const flush = FLUSH_PKT;
  assert.equal(flush.toString(), "0000");
  const cmd = encodeReceivePackCommand({
    oldSha: "a".repeat(64),
    newSha: "b".repeat(64),
    refName: "refs/heads/main",
    objectFormat: "sha256",
  });
  const first = readOnePkt(cmd, 0);
  assert.equal(first.next + 4, cmd.length);
  assert.equal(cmd.subarray(first.next).toString(), "0000");
  const text = first.payload.toString("utf8");
  assert.ok(text.startsWith(`${"a".repeat(64)} ${"b".repeat(64)} refs/heads/main\0`));
  assert.ok(text.includes("report-status") && text.includes("side-band-64k") && text.includes("object-format=sha256"));
});

test("advertisement and report-status parsers accept valid and reject broken reports", () => {
  const oldSha = "1".repeat(64);
  const newSha = "2".repeat(64);
  const adv = [
    Buffer.from(`${oldSha} refs/heads/main\0report-status side-band-64k object-format=sha256 agent=x\n`),
    Buffer.from(`${"3".repeat(64)} refs/heads/dev\n`),
    FLUSH_PKT.subarray(0, 0),
  ];
  const parsed = parseAdvertisementPackets(adv);
  assert.equal(parsed.refs.get("refs/heads/main"), oldSha);
  assert.equal(parsed.refs.get("refs/heads/dev"), "3".repeat(64));
  assert.ok(parsed.caps.includes("side-band-64k"));

  const okInner = Buffer.concat([pktLine("unpack ok\n"), pktLine("ok refs/heads/main\n"), FLUSH_PKT]);
  assert.deepEqual(parseInnerStatusLines(okInner), ["unpack ok", "ok refs/heads/main"]);
  assert.ok(assertPushReport({ innerPayloads: [okInner], refName: "refs/heads/main" }).length === 2);

  const rawInner = Buffer.from("unpack ok\nok refs/heads/main\n", "utf8");
  assert.deepEqual(parseInnerStatusLines(rawInner), ["unpack ok", "ok refs/heads/main"]);
  assert.ok(assertPushReport({ innerPayloads: [rawInner], refName: "refs/heads/main" }).length === 2);
  const rawNg = Buffer.from("unpack ok\nng refs/heads/main rejected\n", "utf8");
  assert.throws(() => assertPushReport({ innerPayloads: [rawNg], refName: "refs/heads/main" }), NonRetryableError);

  const ngInner = Buffer.concat([pktLine("unpack ok\n"), pktLine("ng refs/heads/main non-fast-forward\n"), FLUSH_PKT]);
  assert.throws(
    () => assertPushReport({ innerPayloads: [ngInner], refName: "refs/heads/main" }),
    (e) => e instanceof NonRetryableError && /拒绝/.test(e.message),
  );
  const brokenUnpack = Buffer.concat([pktLine("unpack sha1 error\n"), FLUSH_PKT]);
  assert.throws(() => assertPushReport({ innerPayloads: [brokenUnpack], refName: "refs/heads/main" }), /unpack ok/);
  assert.throws(() => parseInnerStatusLines(Buffer.from("0010abc")), /截断/);

  const cmdOk = buildBundleV3Buffer({
    objectFormat: "sha256",
    entries: [{ sha: newSha, fullRef: "refs/heads/main" }],
    packBytes: Buffer.from([0x50, 0x41, 0x43, 0x4b]),
  });
  assert.ok(cmdOk.toString("ascii").startsWith("# v3 git bundle\n"));
  assert.ok(cmdOk.includes("@object-format=sha256\n"));
  assert.ok(cmdOk.subarray(cmdOk.length - 4).equals(Buffer.from("PACK")));
});

test("HTTP/1.1 Content-Length, 204 and chunked parser only complete on full body", () => {
  const c1 = Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\nhello", "latin1");
  assert.equal(parseHttpMessage(c1).complete, false);
  const c2 = Buffer.concat([c1, Buffer.from(" worldEXTRA", "latin1")]);
  const p2 = parseHttpMessage(c2);
  assert.equal(p2.complete, true);
  assert.equal(p2.body.toString(), "hello world");

  const p204 = parseHttpMessage(Buffer.from("HTTP/1.1 204 No Content\r\nX-Test: 1\r\n\r\n"));
  assert.equal(p204.complete, true);
  assert.equal(p204.status, 204);

  const chRaw = Buffer.from("5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\n\r\n", "latin1");
  const dc = decodeChunked(chRaw);
  assert.equal(dc.done, true);
  assert.equal(dc.body.toString(), "hello world");
  assert.equal(decodeChunked(chRaw.subarray(0, chRaw.length - 2)).done, false);

  const chunkedMsg = Buffer.from("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "latin1");
  assert.equal(parseHttpMessage(Buffer.concat([chunkedMsg, chRaw])).complete, true);
  assert.equal(parseHttpMessage(Buffer.concat([chunkedMsg, chRaw.subarray(0, 9)])).complete, false);

  assert.equal(parseYamlScalarLine("secret: 'abc 123'\n", "secret"), "abc 123");
});

test("selectAliveLeafNodes filters dead nodes, groups and special targets, sorts by latency", () => {
  const out = selectAliveLeafNodes({
    delays: { B: 300, A: 100, C: 100, DEAD: 0, Group: 50, DIR: 10, OUTSIDE: 5, "Traffic: 0 GB / 100 GB": 20 },
    proxies: {
      A: { type: "Shadowsocks" },
      B: { type: "Trojan" },
      C: { type: "Vmess" },
      DEAD: { type: "Shadowsocks" },
      Group: { type: "Selector" },
      DIR: { type: "Direct" },
      OUTSIDE: { type: "Shadowsocks" },
      "Traffic: 0 GB / 100 GB": { type: "Http" },
    },
    groupAll: ["A", "B", "C", "DEAD", "Group", "DIR", "Traffic: 0 GB / 100 GB"],
  });
  assert.deepEqual(out.map((x) => x.name), ["A", "C", "B"]);
});

test("remote SSH URL parser and env scrubbing", () => {
  assert.deepEqual(parseRemoteSshUrl("git@github.com:Louhc/TydoraWeb.git"), {
    userHost: "git@github.com", host: "github.com", port: null, repoPath: "Louhc/TydoraWeb.git",
  });
  assert.deepEqual(parseRemoteSshUrl("ssh://git@github.com:2222/org/repo.git"), {
    userHost: "git@github.com", host: "github.com", port: 2222, repoPath: "org/repo.git",
  });
  assert.equal(parseRemoteSshUrl("https://github.com/org/repo.git"), null);

  const env = mergeEnvWithoutProxy({ PATH: "p", HTTP_PROXY: "x", https_proxy: "y", All_Proxy: "z", NO_PROXY: "n" });
  assert.deepEqual(env, { PATH: "p" });
  assert.ok(buildShimCmdContent({ nodeExe: "C:\\n.exe", scriptPath: "D:\\s.mjs" }).includes('"C:\\n.exe" "D:\\s.mjs" git-shim %*'));
});

test("ByteStreamReader handles partial chunks, EOF and timeout without hanging", async () => {
  const pt = new PassThrough();
  const reader = new ByteStreamReader(pt);
  const p1 = reader.readExact(5, 1000);
  pt.write("ab");
  setTimeout(() => pt.write("cde"), 20);
  assert.equal((await p1).toString(), "abcde");

  const pktP = reader.readPkt(1000);
  const payload = Buffer.from("ping");
  const frame = pktLine(payload);
  pt.write(frame.subarray(0, 2));
  pt.end(frame.subarray(2));
  const item = await pktP;
  assert.equal(item.payload.toString(), "ping");

  await assert.rejects(reader.readExact(4, 1000), /流/);

  const pt2 = new PassThrough();
  const r2 = new ByteStreamReader(pt2);
  const t0 = Date.now();
  await assert.rejects(r2.readExact(4, 50), /超时/);
  assert.ok(Date.now() - t0 < 500);
  pt2.end();
});

test("offline SHA-256 repo: verified bundle passes bundle verify + ls-remote and CLI git-shim", () => {
  const realGit = realGitPath();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-bundle-test-"));
  try {
    const src = path.join(tmp, "src");
    fs.mkdirSync(src, { recursive: true });
    runGit(realGit, tmp, ["init", "-b", "main", "--object-format=sha256", src]);
    runGit(realGit, src, ["config", "user.name", "Test User"]);
    runGit(realGit, src, ["config", "user.email", "test@example.com"]);
    fs.writeFileSync(path.join(src, "a.txt"), "one\n");
    runGit(realGit, src, ["add", "a.txt"]);
    runGit(realGit, src, ["commit", "-m", "c1"]);
    fs.writeFileSync(path.join(src, "a.txt"), "two\n");
    runGit(realGit, src, ["add", "a.txt"]);
    runGit(realGit, src, ["commit", "-m", "c2"]);
    const headSha = runGit(realGit, src, ["rev-parse", "HEAD"]);

    const bundle1 = path.join(tmp, "direct.bundle");
    const created = createVerifiedBundleSync({ realGit, repoRoot: src, target: bundle1, revs: ["main"] });
    assert.equal(created.sha, headSha);
    assert.ok(created.size > 100);

    runGit(realGit, src, ["bundle", "verify", bundle1]);
    const lsOut = runGit(realGit, src, ["ls-remote", bundle1, "main"]);
    assert.equal(lsOut.split(/\s+/)[0], headSha);
    assert.ok(lsOut.includes("refs/heads/main"));

    const bundle2 = path.join(tmp, "via-shim.bundle");
    const shimRun = spawnSync(process.execPath, [SCRIPT_PATH, "git-shim", "bundle", "create", bundle2, "main"], {
      cwd: src,
      env: { ...process.env, TYDORA_REAL_GIT: realGit },
      encoding: "utf8",
      timeout: 60000,
    });
    assert.equal(shimRun.status, 0, shimRun.stderr);
    assert.match(shimRun.stdout, /verified bundle/);
    runGit(realGit, src, ["bundle", "verify", bundle2]);

    const fwd = spawnSync(process.execPath, [SCRIPT_PATH, "git-shim", "rev-parse", "HEAD"], {
      cwd: src,
      env: { ...process.env, TYDORA_REAL_GIT: realGit },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(fwd.status, 0);
    assert.equal(String(fwd.stdout).trim(), headSha);

    assert.throws(() => createVerifiedBundleSync({ realGit, repoRoot: src, target: path.join(tmp, "bad.bundle"), revs: [`^${headSha}`] }), /不支持参数/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("killProcessTree removes both parent and spawned child processes on Windows", async () => {
  if (process.platform !== "win32") return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-tree-kill-"));
  try {
    const pidFile = path.join(tmp, "child.pid");
    const code = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},10000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},10000);`;
    const parent = spawn(process.execPath, ["-e", code], { stdio: "ignore", windowsHide: true });
    let childPid = 0;
    for (let i = 0; i < 50; i++) {
      if (fs.existsSync(pidFile)) { childPid = Number(fs.readFileSync(pidFile, "utf8")); if (childPid) break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(childPid > 0, "子进程 pid 已生成");

    const alive = (pid) => {
      const r = spawnSync(tasklistPath(), ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8", windowsHide: true });
      return String(r.stdout).includes(String(pid));
    };
    assert.equal(alive(parent.pid), true);
    assert.equal(alive(childPid), true);

    killProcessTree(parent.pid);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(alive(parent.pid), false, "父进程已终止");
    assert.equal(alive(childPid), false, "子进程已终止（无孤儿残留）");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function tasklistPath() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tasklist.exe");
}
