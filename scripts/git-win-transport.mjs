#!/usr/bin/env node
// Windows 本机 Git 推送与部署封装：
// - push：优先标准代理 git push（短超时 + 整树清理）；失败自动回退到 git pack-objects 出包 + 原生 ssh.exe git-receive-pack 协议传输。
// - deploy：临时 PATH 注入 git shim，仅接管 git bundle create（落盘出包 + git bundle verify），其余原样执行 deploy.ps1（零代理、带看门狗）。
// 不修改 core.sshCommand、SSH 配置或代理配置文件；临时切换代理组时必须恢复原选择。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FLUSH_PKT = Buffer.from("0000", "ascii");
export class NonRetryableError extends Error {}

export const DEFAULT_PROXY_URL = "http://127.0.0.1:7890";
export const DEFAULT_GROUP_NAME = "Proxies";
const DEFAULT_DELAY_URL_GITHUB = "https://github.com/favicon.ico";
const SELF_PATH = fileURLToPath(import.meta.url);
const GROUP_TYPES = new Set(["Selector", "URLTest", "Fallback"]);
const EXCLUDED_NODE_TYPES = new Set([...GROUP_TYPES, "Direct", "Reject", "Compatible"]);
const EXCLUDED_NODE_NAMES = new Set(["DIRECT", "REJECT", "GLOBAL"]);

export function pktLine(payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  return Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, "0"), "ascii"), body]);
}

export function encodeReceivePackCommand({ oldSha, newSha, refName, objectFormat }) {
  const caps = ["report-status", "side-band-64k"];
  if (objectFormat) caps.push(`object-format=${objectFormat}`);
  const line = `${oldSha} ${newSha} ${refName}\0 ${caps.join(" ")}\n`;
  return Buffer.concat([pktLine(line), FLUSH_PKT]);
}

export function readOnePkt(buf, offset = 0) {
  if (offset + 4 > buf.length) return null;
  const hex = buf.toString("ascii", offset, offset + 4);
  if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error(`非法 pkt-line 长度：${hex}`);
  const size = parseInt(hex, 16);
  if (size === 0) return { next: offset + 4, payload: null, flush: true };
  if (size < 4) throw new Error(`非法 pkt-line 长度值：${size}`);
  if (offset + size > buf.length) return null;
  return { next: offset + size, payload: buf.subarray(offset + 4, offset + size), flush: false };
}

export function parseAdvertisementPackets(payloads) {
  const refs = new Map();
  let caps = [];
  let first = true;
  for (const p of payloads) {
    if (!p || p.length === 0) continue;
    let text = p.toString("utf8");
    if (first && text.includes("\0")) {
      const idx = text.indexOf("\0");
      caps = text.slice(idx + 1).trim().split(/\s+/).filter(Boolean);
      text = text.slice(0, idx);
    }
    first = false;
    const clean = text.trim();
    if (!clean) continue;
    const space = clean.indexOf(" ");
    if (space > 0) refs.set(clean.slice(space + 1), clean.slice(0, space));
  }
  return { refs, caps };
}

export function parseInnerStatusLines(buf) {
  if (buf.length === 0) return [];
  const preview = buf.subarray(0, Math.min(16, buf.length)).toString("utf8");
  if (/^(unpack |ok |ng )/.test(preview)) {
    return buf.toString("utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  const lines = [];
  let off = 0;
  while (off < buf.length) {
    const item = readOnePkt(buf, off);
    if (!item) {
      if (buf.subarray(off).every((b) => b === 0x30)) break;
      throw new Error(`report-status 内层包含截断数据（剩余 ${buf.length - off} 字节）：${buf.subarray(0, 80).toString("utf8")}`);
    }
    off = item.next;
    if (item.flush || item.payload.length === 0) continue;
    const text = item.payload.toString("utf8").trim();
    if (text) lines.push(text);
  }
  return lines;
}

export function assertPushReport({ innerPayloads, refName }) {
  const innerBuf = Buffer.concat(innerPayloads);
  const lines = parseInnerStatusLines(innerBuf);
  const ng = lines.filter((l) => l.startsWith("ng "));
  if (ng.length > 0) throw new NonRetryableError(`远端拒绝更新：${ng.join("; ")}`);
  if (!lines.some((l) => l === "unpack ok")) throw new Error(`缺少 unpack ok：${lines.join("; ") || "<空>"}`);
  if (!lines.includes(`ok ${refName}`)) throw new Error(`缺少 ok ${refName}：${lines.join("; ")}`);
  return lines;
}

export function decodeChunked(raw) {
  const out = [];
  let pos = 0;
  while (true) {
    const nl = raw.indexOf("\r\n", pos);
    if (nl < 0) return { done: false, body: Buffer.alloc(0) };
    const hexPart = raw.subarray(pos, nl).toString("ascii").split(";")[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(hexPart)) throw new Error(`非法 chunk 长度：${hexPart}`);
    const size = parseInt(hexPart, 16);
    pos = nl + 2;
    if (size === 0) {
      if (raw.length >= pos + 2 && raw[pos] === 0x0d && raw[pos + 1] === 0x0a) {
        return { done: true, body: Buffer.concat(out), next: pos + 2 };
      }
      const endTrailers = raw.indexOf("\r\n\r\n", pos);
      if (endTrailers >= 0) return { done: true, body: Buffer.concat(out), next: endTrailers + 4 };
      return { done: false, body: Buffer.alloc(0) };
    }
    if (raw.length < pos + size + 2) return { done: false, body: Buffer.alloc(0) };
    out.push(raw.subarray(pos, pos + size));
    pos += size + 2;
  }
}

export function parseHttpMessage(buf, allowEofBody = false) {
  const headerEnd = buf.indexOf("\r\n\r\n");
  if (headerEnd < 0) return { complete: false };
  const head = buf.subarray(0, headerEnd).toString("latin1");
  const mStatus = head.match(/^HTTP\/\d(?:\.\d)?\s+(\d+)/i);
  if (!mStatus) throw new Error(`非法 HTTP 状态行：${head.split("\r\n")[0]}`);
  const status = Number(mStatus[1]);
  const headers = head.toLowerCase();
  const bodyStart = headerEnd + 4;
  if (status === 204 || status === 304) return { complete: true, status, body: Buffer.alloc(0) };
  if (headers.includes("transfer-encoding:") && headers.includes("chunked")) {
    const chunk = decodeChunked(buf.subarray(bodyStart));
    return chunk.done ? { complete: true, status, body: chunk.body } : { complete: false };
  }
  const mLen = head.match(/\r\ncontent-length:\s*(\d+)/i);
  if (mLen) {
    const len = Number(mLen[1]);
    if (buf.length - bodyStart < len) return { complete: false };
    return { complete: true, status, body: buf.subarray(bodyStart, bodyStart + len) };
  }
  if (allowEofBody) return { complete: true, status, body: buf.subarray(bodyStart) };
  return { complete: false };
}

export function parseYamlScalarLine(text, key) {
  const m = text.match(new RegExp(`^${key}:\\s*(.*)$`, "m"));
  if (!m) return "";
  let v = m[1].trim();
  if (v.length >= 2 && v[0] === v[v.length - 1] && (v[0] === "'" || v[0] === '"')) v = v.slice(1, -1);
  return v;
}

export function collectMihomoSecrets(configTexts) {
  const out = [""];
  for (const text of configTexts) {
    const s = parseYamlScalarLine(text || "", "secret");
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

export function selectAliveLeafNodes({ delays, proxies, groupAll }) {
  const allowed = new Set(groupAll || []);
  const out = [];
  for (const [name, delay] of Object.entries(delays || {})) {
    if (typeof delay !== "number" || !Number.isFinite(delay) || delay <= 0) continue;
    if (allowed.size > 0 && !allowed.has(name)) continue;
    const info = proxies?.[name];
    if (!info || EXCLUDED_NODE_TYPES.has(info.type) || EXCLUDED_NODE_NAMES.has(name)) continue;
    if (/^(traffic\b|expire\b|套餐|到期|剩余流量)/i.test(name)) continue;
    out.push({ name, delay });
  }
  out.sort((a, b) => (a.delay - b.delay) || a.name.localeCompare(b.name));
  return out;
}

export function parseRemoteSshUrl(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (raw.startsWith("ssh://")) {
    const u = new URL(raw);
    if (u.protocol !== "ssh:" || !u.hostname) return null;
    const userHost = u.username ? `${decodeURIComponent(u.username)}@${u.hostname}` : u.hostname;
    return {
      userHost,
      host: u.hostname,
      port: u.port ? Number(u.port) : null,
      repoPath: decodeURIComponent(u.pathname.replace(/^\/+/, "")),
    };
  }
  const m = raw.match(/^([^@:/]+)@([^:/]+):(.+)$/);
  if (!m) return null;
  return { userHost: `${m[1]}@${m[2]}`, host: m[2], port: null, repoPath: m[3] };
}

export function mergeEnvWithoutProxy(baseEnv) {
  const out = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (/^(https?|all|no)_proxy$/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export function buildShimCmdContent({ nodeExe, scriptPath }) {
  return `@echo off\r\n"${nodeExe}" "${scriptPath}" git-shim %*\r\n`;
}

export class ByteStreamReader {
  constructor(stream) {
    this.buf = Buffer.alloc(0);
    this.ended = false;
    this.error = null;
    this.waiters = [];
    stream.on("data", (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
      this._drain();
    });
    stream.on("end", () => {
      this.ended = true;
      this._drain();
    });
    stream.on("error", (err) => {
      this.error = err;
      this._drain();
    });
    stream.on("close", () => {
      this.ended = true;
      this._drain();
    });
  }

  _drain() {
    while (this.waiters.length > 0) {
      const w = this.waiters[0];
      if (this.error) {
        clearTimeout(w.timer);
        this.waiters.shift();
        w.reject(this.error);
      } else if (this.buf.length >= w.n) {
        const slice = this.buf.subarray(0, w.n);
        this.buf = this.buf.subarray(w.n);
        clearTimeout(w.timer);
        this.waiters.shift();
        w.resolve(slice);
      } else if (this.ended) {
        clearTimeout(w.timer);
        this.waiters.shift();
        w.reject(new Error(`流提前结束（需要 ${w.n} 字节，仅剩 ${this.buf.length} 字节）`));
      } else {
        break;
      }
    }
  }

  readExact(n, timeoutMs = 30000) {
    if (this.buf.length >= n) {
      const slice = this.buf.subarray(0, n);
      this.buf = this.buf.subarray(n);
      return Promise.resolve(slice);
    }
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error(`流已结束（需要 ${n} 字节）`));
    return new Promise((resolve, reject) => {
      const w = { n, resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`读取 ${n} 字节超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  async readPkt(timeoutMs = 30000) {
    const hdr = await this.readExact(4, timeoutMs);
    const size = parseInt(hdr.toString("ascii"), 16);
    if (size === 0) return { payload: null, flush: true };
    if (size < 4 || Number.isNaN(size)) throw new Error(`非法远端 pkt 头：${hdr.toString("ascii")}`);
    if (size === 1 || size === 2) return { payload: Buffer.alloc(0), flush: false };
    return { payload: await this.readExact(size - 4, timeoutMs), flush: false };
  }
}

function isWindows() {
  return process.platform === "win32";
}

function powershellExe() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function taskkillExe() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
}

export function killProcessTree(pid) {
  if (!pid) return;
  const root = Number(pid);
  if (!Number.isInteger(root) || root <= 0) return;
  if (isWindows()) {
    const ps = [
      "$all = Get-CimInstance Win32_Process",
      "$seen = @{}",
      "$list = New-Object System.Collections.Generic.List[int]",
      "$q = New-Object System.Collections.Generic.Queue[int]",
      `$q.Enqueue(${root})`,
      "while ($q.Count -gt 0) {",
      "  $parentId = $q.Dequeue()",
      "  foreach ($c in ($all | Where-Object { $_.ParentProcessId -eq $parentId -and $_.Name -ne 'conhost.exe' })) {",
      "    if (-not $seen.ContainsKey([int]$c.ProcessId)) {",
      "      $seen[[int]$c.ProcessId] = $true",
      "      $list.Add([int]$c.ProcessId)",
      "      $q.Enqueue([int]$c.ProcessId)",
      "    }",
      "  }",
      "}",
      "$arr = $list.ToArray()",
      "[array]::Reverse($arr)",
      "foreach ($targetPid in $arr) { Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue }",
      `Stop-Process -Id ${root} -Force -ErrorAction SilentlyContinue`,
      "$checkIds = @($arr) + " + root,
      "$deadline = (Get-Date).AddSeconds(5)",
      "while ((Get-Date) -lt $deadline) {",
      "  $remain = @($checkIds | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })",
      "  if ($remain.Count -eq 0) { break }",
      "  Start-Sleep -Milliseconds 100",
      "}",
    ].join("\n");
    const r = spawnSync(powershellExe(), ["-NoProfile", "-Command", ps], { encoding: "utf8", windowsHide: true, timeout: 25000 });
    if (r.status !== 0) {
      spawnSync(taskkillExe(), ["/PID", String(root), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10000 });
    }
  } else {
    try { process.kill(-root, "SIGKILL"); } catch { /* fallback below */ }
    try { process.kill(root, "SIGKILL"); } catch { /* already exited */ }
  }
}

function resolveExecutableOnPath(name, cwd) {
  const cmd = isWindows() ? "where.exe" : "which";
  const r = spawnSync(cmd, [name], { cwd, encoding: "utf8", timeout: 10000, windowsHide: true });
  if (r.status !== 0) return null;
  const lines = String(r.stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines.find((p) => /\.exe$/i.test(p) || !isWindows()) || lines[0] || null;
}

export function resolveRealGit(cwd = process.cwd()) {
  if (process.env.TYDORA_REAL_GIT && fs.existsSync(process.env.TYDORA_REAL_GIT)) return process.env.TYDORA_REAL_GIT;
  const found = resolveExecutableOnPath("git", cwd);
  if (!found) throw new Error("PATH 中未找到 git");
  return found;
}

function gitSync(realGit, args, { cwd, timeoutMs = 60000, allowFail = false } = {}) {
  const r = spawnSync(realGit, args, { cwd, encoding: "utf8", timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (!allowFail && (r.status !== 0 || r.error)) {
    throw new Error(`git ${args.join(" ")} 失败（status=${r.status}）：${r.error?.message || r.stderr || r.stdout}`);
  }
  return r;
}

function gitText(realGit, args, cwd, allowFail = false) {
  return String(gitSync(realGit, args, { cwd, allowFail }).stdout || "").trim();
}

function runChildToLog({ cmd, args, cwd, env, timeoutMs, stdinFile }) {
  return new Promise((resolve) => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-proc-log-"));
    const logFile = path.join(logDir, "output.log");
    const logFd = fs.openSync(logFile, "w");
    const inFd = stdinFile ? fs.openSync(stdinFile, "r") : null;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: [inFd === null ? "ignore" : inFd, logFd, logFd], windowsHide: true });
    } catch (error) {
      fs.closeSync(logFd);
      if (inFd !== null) fs.closeSync(inFd);
      fs.rmSync(logDir, { recursive: true, force: true });
      resolve({ code: -1, timedOut: false, output: String(error.message || error) });
      return;
    }
    fs.closeSync(logFd);
    if (inFd !== null) fs.closeSync(inFd);

    let timedOut = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardTimer);
      let output = "";
      try { output = fs.readFileSync(logFile, "utf8"); } catch { /* ignore */ }
      try { fs.rmSync(logDir, { recursive: true, force: true }); } catch { /* ignore */ }
      resolve({ code: code ?? -1, timedOut, output });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
      child.kill("SIGKILL");
    }, timeoutMs);
    const hardTimer = setTimeout(() => finish(-999), timeoutMs + 15000);
    child.on("error", () => finish(-1));
    child.on("exit", (code) => setTimeout(() => finish(code), 150));
  });
}

function mihomoHttpRequest({ pipePath, secret, method, reqPath, body, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
    let headers = `${method} ${reqPath} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n`;
    if (secret) headers += `Authorization: Bearer ${secret}\r\n`;
    if (payload) headers += `Content-Type: application/json\r\nContent-Length: ${payload.length}\r\n`;
    headers += "\r\n";

    const socket = net.createConnection(pipePath);
    let buf = Buffer.alloc(0);
    let settled = false;
    const finishOk = (value) => { if (!settled) { settled = true; socket.destroy(); resolve(value); } };
    const finishErr = (err) => { if (!settled) { settled = true; socket.destroy(); reject(err); } };
    const tryParse = (allowEof) => {
      try {
        const parsed = parseHttpMessage(buf, allowEof);
        if (parsed.complete) finishOk(parsed);
      } catch (e) {
        finishErr(e);
      }
    };
    socket.setTimeout(timeoutMs, () => finishErr(new Error(`mihomo 请求超时：${method} ${reqPath}`)));
    socket.on("connect", () => socket.write(payload ? Buffer.concat([Buffer.from(headers, "utf8"), payload]) : Buffer.from(headers, "utf8")));
    socket.on("data", (chunk) => { buf = Buffer.concat([buf, chunk]); tryParse(false); });
    socket.on("end", () => {
      if (!settled) {
        tryParse(true);
        if (!settled) finishErr(new Error("mihomo 管道提前结束响应"));
      }
    });
    socket.on("error", (e) => finishErr(e));
  });
}

function mihomoConfigTexts() {
  const roots = [
    path.join(process.env.APPDATA || "", "io.github.clash-verge-rev.clash-verge-rev"),
    path.join(process.env.APPDATA || "", "clash-verge"),
  ];
  const texts = [];
  for (const dir of roots) {
    for (const name of ["config.yaml", "clash-verge.yaml", "verge.yaml"]) {
      try { texts.push(fs.readFileSync(path.join(dir, name), "utf8")); } catch { /* optional */ }
    }
  }
  return texts;
}

async function connectMihomo(timeoutMs = 3000) {
  let pipes = [];
  try {
    pipes = fs.readdirSync("\\\\.\\pipe\\").filter((p) => p.startsWith("verge-mihomo-"));
  } catch {
    return null;
  }
  if (pipes.length === 0) return null;
  const secrets = collectMihomoSecrets(mihomoConfigTexts());
  const attempts = [];
  for (const p of pipes) {
    const pipePath = "\\\\.\\pipe\\" + p;
    for (const secret of secrets) {
      attempts.push(
        mihomoHttpRequest({ pipePath, secret, method: "GET", reqPath: "/version", timeoutMs })
          .then((r) => (r.status >= 200 && r.status < 300 ? { pipePath, secret } : Promise.reject(new Error(String(r.status))))),
      );
    }
  }
  try {
    return await Promise.any(attempts);
  } catch {
    return null;
  }
}

function createMihomoClient(conn) {
  async function call(method, reqPath, body, timeoutMs = 8000) {
    const r = await mihomoHttpRequest({ pipePath: conn.pipePath, secret: conn.secret, method, reqPath, body, timeoutMs });
    if (r.status < 200 || r.status >= 300) {
      throw new Error(`mihomo ${method} ${reqPath} -> HTTP ${r.status}: ${r.body.toString("utf8").slice(0, 200)}`);
    }
    return r.body;
  }
  return {
    getJson: async (p, timeoutMs = 15000) => JSON.parse((await call("GET", p, undefined, timeoutMs)).toString("utf8")),
    putProxy: async (groupName, nodeName) => {
      await call("PUT", `/proxies/${encodeURIComponent(groupName)}`, { name: nodeName }, 10000);
    },
  };
}

function resolveSshExe(realGit, repoRoot) {
  const configured = gitText(realGit, ["config", "--get", "core.sshCommand"], repoRoot, true);
  const clean = configured.replace(/^"|"$/g, "").trim();
  if (clean && !/\s/.test(clean) && fs.existsSync(clean)) return clean;
  const winDefault = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
  if (fs.existsSync(winDefault)) return winDefault;
  return resolveExecutableOnPath("ssh", repoRoot) || "ssh";
}

async function lsRemoteSha({ realGit, repoRoot, remoteName, refName, proxyUrl, timeoutMs = 20000 }) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (proxyUrl) env.HTTPS_PROXY = proxyUrl;
  const r = await runChildToLog({
    cmd: realGit,
    args: ["ls-remote", remoteName, refName],
    cwd: repoRoot,
    env,
    timeoutMs,
  });
  if (r.code !== 0) return null;
  for (const line of r.output.split(/\r?\n/)) {
    const [sha, name] = line.trim().split(/\s+/);
    if (sha && (!name || name === refName)) return sha;
  }
  return null;
}

export function createVerifiedBundleSync({ realGit, repoRoot, target, revs }) {
  if (!Array.isArray(revs) || revs.length === 0) throw new Error("bundle 至少需要一个正引用 rev");
  for (const rev of revs) {
    if (typeof rev !== "string" || rev.startsWith("-") || rev.startsWith("^")) {
      throw new Error(`bundle shim 不支持参数：${rev}`);
    }
  }
  const entries = revs.map((rev) => {
    const fullRef = gitText(realGit, ["rev-parse", "--symbolic-full-name", rev], repoRoot);
    if (!fullRef.startsWith("refs/")) throw new Error(`无法解析为完整引用：${rev} -> ${fullRef}`);
    const sha = gitText(realGit, ["rev-parse", rev], repoRoot);
    return { sha, fullRef };
  });
  let objectFormat = gitText(realGit, ["rev-parse", "--show-object-format"], repoRoot, true);
  if (objectFormat !== "sha1" && objectFormat !== "sha256") objectFormat = entries[0].sha.length === 64 ? "sha256" : "sha1";

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-bundle-"));
  const packFile = path.join(tmp, "pack.bin");
  const revFile = path.join(tmp, "revs.txt");
  const errFile = path.join(tmp, "pack.err");
  try {
    fs.writeFileSync(revFile, entries.map((e) => e.sha).join("\n") + "\n", "ascii");
    const inFd = fs.openSync(revFile, "r");
    const outFd = fs.openSync(packFile, "w");
    const errFd = fs.openSync(errFile, "w");
    let r;
    try {
      r = spawnSync(realGit, ["pack-objects", "--revs", "--stdout", "--thin", "--delta-base-offset", "-q"], {
        cwd: repoRoot,
        stdio: [inFd, outFd, errFd],
        timeout: 180000,
        windowsHide: true,
      });
    } finally {
      fs.closeSync(inFd);
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    if (r.error || r.status !== 0) {
      const errText = fs.existsSync(errFile) ? fs.readFileSync(errFile, "utf8") : "";
      throw new Error(`pack-objects 失败：${r.error?.message || errText}`);
    }
    const header = buildBundleV3Buffer({ objectFormat, entries, packBytes: Buffer.alloc(0) });
    const pack = fs.readFileSync(packFile);
    fs.writeFileSync(target, Buffer.concat([header, pack]));
    const verify = gitSync(realGit, ["bundle", "verify", target], { cwd: repoRoot, allowFail: true, timeoutMs: 120000 });
    if (verify.status !== 0) {
      try { fs.unlinkSync(target); } catch { /* ignore */ }
      throw new Error(`git bundle verify 未通过：${verify.stderr || verify.stdout}`);
    }
    return { target, sha: entries[0].sha, size: fs.statSync(target).size };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function buildBundleV3Header({ objectFormat, entries }) {
  let h = `# v3 git bundle\n@object-format=${objectFormat}\n`;
  for (const e of entries) h += `${e.sha} ${e.fullRef}\n`;
  return Buffer.from(h + "\n", "ascii");
}

export function buildBundleV3Buffer({ objectFormat, entries, packBytes }) {
  return Buffer.concat([buildBundleV3Header({ objectFormat, entries }), packBytes]);
}

async function pushViaNativeSsh({ repoRoot, remoteName, refName, realGit, sshExe, timeoutMs = 25000 }) {
  const remoteUrl = gitText(realGit, ["remote", "get-url", remoteName], repoRoot);
  const remoteInfo = parseRemoteSshUrl(remoteUrl);
  if (!remoteInfo) throw new NonRetryableError(`回退协议仅支持 SSH remote URL，当前为：${remoteUrl}`);

  const localSha = gitText(realGit, ["rev-parse", refName], repoRoot);
  const objectFormat = localSha.length === 64 ? "sha256" : "sha1";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-native-push-"));

  const sshArgs = [
    ...(remoteInfo.port ? ["-p", String(remoteInfo.port)] : []),
    remoteInfo.userHost,
    `git-receive-pack '${remoteInfo.repoPath.replace(/'/g, "'\\''")}'`,
  ];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  const proc = spawn(sshExe, sshArgs, { cwd: repoRoot, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });

  let stderrText = "";
  proc.stderr.on("data", (c) => { stderrText = (stderrText + c.toString("utf8")).slice(-16384); });
  const reader = new ByteStreamReader(proc.stdout);

  const cleanupProc = async (graceMs = 3000) => {
    if (proc.exitCode !== null) return;
    await Promise.race([
      new Promise((r) => proc.once("exit", r)),
      new Promise((r) => setTimeout(r, graceMs)),
    ]);
    if (proc.exitCode === null) killProcessTree(proc.pid);
  };

  try {
    const advPayloads = [];
    while (true) {
      const item = await reader.readPkt(timeoutMs);
      if (item.flush) break;
      if (item.payload.length > 0) advPayloads.push(item.payload);
    }
    const { refs, caps } = parseAdvertisementPackets(advPayloads);
    const oldSha = refs.get(refName);
    if (!oldSha) throw new NonRetryableError(`远端不存在分支 ${refName}，本工具默认不新建远端分支`);
    if (oldSha === localSha) {
      return { alreadyUpToDate: true, sha: localSha, lines: ["up-to-date"] };
    }

    const objType = gitText(realGit, ["cat-file", "-t", oldSha], repoRoot, true);
    if (objType !== "commit") throw new NonRetryableError(`本地缺少远端基点提交对象 ${oldSha}（cat-file 返回 ${objType || "空"}），请先同步仓库对象后再推送`);
    const ff = gitSync(realGit, ["merge-base", "--is-ancestor", oldSha, localSha], { cwd: repoRoot, allowFail: true });
    if (ff.status !== 0) throw new NonRetryableError(`拒绝非快进推送：${oldSha} 不是 ${localSha} 的祖先`);

    const revFile = path.join(tmp, "revs.txt");
    const packFile = path.join(tmp, "pack.bin");
    fs.writeFileSync(revFile, `${localSha}\n^${oldSha}\n`, "ascii");
    const inFd = fs.openSync(revFile, "r");
    const outFd = fs.openSync(packFile, "w");
    const errFd = fs.openSync(path.join(tmp, "pack.err"), "w");
    let pr;
    try {
      pr = spawnSync(realGit, ["pack-objects", "--all-progress-implied", "--revs", "--stdout", "--thin", "--delta-base-offset", "-q"], {
        cwd: repoRoot,
        stdio: [inFd, outFd, errFd],
        timeout: 60000,
        windowsHide: true,
      });
    } finally {
      fs.closeSync(inFd);
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    if (pr.error || pr.status !== 0) throw new Error(`pack-objects 失败：${pr.error?.message || "exit " + pr.status}`);
    const packBytes = fs.readFileSync(packFile);
    const header = encodeReceivePackCommand({ oldSha, newSha: localSha, refName, objectFormat });
    const useSideband = caps.includes("side-band-64k");

    let writeErr = null;
    const writer = new Promise((resolve) => {
      proc.stdin.on("error", (e) => { writeErr = e; resolve(); });
      proc.stdin.write(Buffer.concat([header, packBytes]), () => {
        proc.stdin.end(() => resolve());
      });
    });

    const ch1 = [];
    const rawStatus = [];
    const extraErr = [];
    let outerDone = false;
    const readLoop = (async () => {
      while (!outerDone) {
        let item;
        try {
          item = await reader.readPkt(timeoutMs);
        } catch (e) {
          if (ch1.length > 0 || rawStatus.length > 0) { outerDone = true; break; }
          throw e;
        }
        if (item.flush) { outerDone = true; break; }
        const p = item.payload;
        if (p.length === 0) continue;
        if (useSideband) {
          const ch = p[0];
          const body = p.subarray(1);
          if (ch === 1) ch1.push(body);
          else if (ch === 3) extraErr.push(body);
        } else {
          rawStatus.push(p);
        }
      }
    })();

    let hardTimer;
    const hardDeadline = new Promise((_, reject) => {
      hardTimer = setTimeout(() => reject(new Error(`receive-pack 响应超时（${timeoutMs}ms）\n${stderrText}`)), timeoutMs + 10000);
    });
    try {
      await Promise.race([Promise.all([writer, readLoop]), hardDeadline]);
      await writer;
    } finally {
      clearTimeout(hardTimer);
    }

    const statusChunks = useSideband ? ch1 : rawStatus;
    const statusBuf = Buffer.concat(statusChunks);
    const innerPayloads = [];
    let off = 0;
    while (off < statusBuf.length) {
      const it = readOnePkt(statusBuf, off);
      if (!it) break;
      off = it.next;
      if (!it.flush && it.payload.length > 0) innerPayloads.push(it.payload);
    }
    let lines;
    try {
      lines = assertPushReport({ innerPayloads, refName });
    } catch (e) {
      if (e instanceof NonRetryableError) throw e;
      throw new Error(`${e.message}（statusBuf 预览 hex=${statusBuf.subarray(0, 32).toString("hex")}）`);
    }
    return { alreadyUpToDate: false, sha: localSha, lines, size: packBytes.length, extraErr: Buffer.concat(extraErr).toString("utf8") };
  } finally {
    try { proc.stdin.destroy(); } catch { /* ignore */ }
    await cleanupProc(3000);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function updateLocalTrackingRef({ realGit, repoRoot, remoteName, branch, sha }) {
  const ref = `refs/remotes/${remoteName}/${branch}`;
  const ok = gitSync(realGit, ["check-ref-format", ref], { cwd: repoRoot, allowFail: true });
  if (ok.status === 0) gitSync(realGit, ["update-ref", ref, sha], { cwd: repoRoot });
}

export async function pushSmart({
  repoRoot = process.cwd(),
  remoteName = "origin",
  branch,
  proxyUrl = process.env.TYDORA_GIT_PROXY || DEFAULT_PROXY_URL,
  groupName = process.env.TYDORA_PROXY_GROUP || DEFAULT_GROUP_NAME,
  fastTimeoutMs = Number(process.env.TYDORA_PUSH_FAST_TIMEOUT_MS || 20000),
  maxCandidates = 5,
} = {}) {
  const realGit = resolveRealGit(repoRoot);
  const resolvedBranch = branch || gitText(realGit, ["branch", "--show-current"], repoRoot) || "main";
  const refName = `refs/heads/${resolvedBranch}`;
  const localSha = gitText(realGit, ["rev-parse", refName], repoRoot);
  const pushEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", HTTPS_PROXY: proxyUrl };

  console.log(`[push] 先尝试标准 git push ${remoteName} ${refName}（超时 ${Math.round(fastTimeoutMs / 1000)}s）`);
  const fast = await runChildToLog({
    cmd: realGit,
    args: ["push", remoteName, refName],
    cwd: repoRoot,
    env: pushEnv,
    timeoutMs: fastTimeoutMs,
  });
  if (fast.code === 0) {
    const remoteSha = await lsRemoteSha({ realGit, repoRoot, remoteName, refName, proxyUrl });
    if (remoteSha === localSha) {
      updateLocalTrackingRef({ realGit, repoRoot, remoteName, branch: resolvedBranch, sha: localSha });
      console.log(`[push] 标准 git push 成功并已核验远端：${localSha}`);
      return { mode: "standard", sha: localSha };
    }
    console.warn(`[push] 标准 push 返回 0 但远端核验不符（remote=${remoteSha}），转入回退通道`);
  } else {
    console.log(`[push] 标准 git push 未完成（code=${fast.code}, timedOut=${fast.timedOut}），进入原生协议回退`);
  }

  const sshExe = resolveSshExe(realGit, repoRoot);
  const conn = await connectMihomo();
  const runOnceAndVerify = async () => {
    const res = await pushViaNativeSsh({ repoRoot, remoteName, refName, realGit, sshExe });
    if (res.alreadyUpToDate) {
      updateLocalTrackingRef({ realGit, repoRoot, remoteName, branch: resolvedBranch, sha: localSha });
      return { ...res, verifiedBy: "advertisement" };
    }
    const remoteSha = await lsRemoteSha({ realGit, repoRoot, remoteName, refName, proxyUrl }) ||
      await lsRemoteSha({ realGit, repoRoot, remoteName, refName, proxyUrl });
    if (remoteSha !== localSha) throw new Error(`回退推送报告成功后 ls-remote 核验不符：remote=${remoteSha} local=${localSha}`);
    updateLocalTrackingRef({ realGit, repoRoot, remoteName, branch: resolvedBranch, sha: localSha });
    return { ...res, verifiedBy: "ls-remote" };
  };

  if (!conn) {
    console.warn("[push] 未发现 mihomo 控制器，使用当前网络直连回退一次");
    const res = await runOnceAndVerify();
    console.log(`[push] 回退推送成功（未切代理节点），远端已核验：${res.sha}`);
    return { mode: "native-direct", ...res };
  }

  const client = createMihomoClient(conn);
  const proxiesData = await client.getJson("/proxies");
  const proxiesMap = proxiesData.proxies || {};
  const groupInfo = proxiesMap[groupName];
  if (!groupInfo || groupInfo.type !== "Selector") {
    throw new Error(`mihomo 未找到可手动切换的选择器组 ${groupName}（当前 type=${groupInfo?.type || "无"}）`);
  }
  const origNow = groupInfo.now;

  let restoreNeeded = false;
  try {
    const delayRaw = await client.getJson(
      `/group/${encodeURIComponent(groupName)}/delay?url=${encodeURIComponent(DEFAULT_DELAY_URL_GITHUB)}&timeout=4000`,
      15000,
    ).catch((e) => {
      console.warn(`[push] 节点组测速接口异常（${e.message}），尝试直接候选探测`);
      return {};
    });
    const candidates = selectAliveLeafNodes({ delays: delayRaw, proxies: proxiesMap, groupAll: groupInfo.all });
    if (candidates.length === 0) throw new Error(`代理组 ${groupName} 内没有能连通 GitHub 的可用叶节点`);
    const tryList = candidates.slice(0, Math.max(1, maxCandidates));
    console.log(`[push] 可用候选节点：${tryList.map((c) => `${c.name}(${c.delay}ms)`).join(", ")}；原选择 ${origNow}`);

    const errors = [];
    for (const c of tryList) {
      restoreNeeded = true;
      await client.putProxy(groupName, c.name);
      const nowAfter = (await client.getJson(`/proxies/${encodeURIComponent(groupName)}`)).now;
      if (nowAfter !== c.name) {
        errors.push(`${c.name}: 组切换未生效`);
        continue;
      }
      try {
        console.log(`[push] 尝试节点 ${c.name}（${c.delay}ms）`);
        const res = await runOnceAndVerify();
        const viaText = res.alreadyUpToDate ? `远端已是最新（${res.verifiedBy}）` : `pack=${res.size} 字节，ls-remote 已核验`;
        console.log(`[push] 推送成功（节点 ${c.name}，${viaText}），远端 = ${res.sha}`);
        return { mode: "native-proxy", node: c.name, ...res };
      } catch (e) {
        const msg = String(e.message || e);
        errors.push(`${c.name}: ${msg.slice(0, 300)}`);
        console.warn(`[push] 节点 ${c.name} 失败：${msg.slice(0, 200)}`);
        if (e instanceof NonRetryableError || e.nonRetryable) throw e;
      }
    }
    throw new Error(`所有候选节点回退推送均失败：\n${errors.join("\n")}`);
  } finally {
    if (restoreNeeded) {
      await client.putProxy(groupName, origNow).catch((e) => console.error(`[push] 恢复代理组异常：${e.message}`));
      let restored = "";
      try { restored = (await client.getJson(`/proxies/${encodeURIComponent(groupName)}`)).now; } catch { /* ignore */ }
      if (restored !== origNow) {
        await new Promise((r) => setTimeout(r, 500));
        await client.putProxy(groupName, origNow).catch(() => {});
        try { restored = (await client.getJson(`/proxies/${encodeURIComponent(groupName)}`)).now; } catch { /* ignore */ }
      }
      console.log(`[push] 代理组 ${groupName} 恢复选择：${restored}（原选择 ${origNow}）`);
      if (restored !== origNow) process.exitCode = 1;
    }
  }
}

export async function runDeployWrapped({
  repoRoot = process.cwd(),
  idleTimeoutMs = Number(process.env.TYDORA_DEPLOY_IDLE_TIMEOUT_MS || 240000),
  overallTimeoutMs = Number(process.env.TYDORA_DEPLOY_OVERALL_TIMEOUT_MS || 1200000),
} = {}) {
  if (!isWindows()) throw new Error("runDeployWrapped 仅适用于 Windows；其他平台使用 deploy/deploy.sh");
  const realGit = resolveRealGit(repoRoot);
  const scriptPath = SELF_PATH;
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-deploy-shim-"));
  fs.writeFileSync(path.join(shimDir, "git.cmd"), buildShimCmdContent({ nodeExe: process.execPath, scriptPath }), "ascii");

  const cacheDir = path.join(repoRoot, ".cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const logPath = path.join(cacheDir, `deploy-transport-${Date.now()}.log`);
  const logFd = fs.openSync(logPath, "w");
  const startedAt = Date.now();
  const bundleTemp = path.join(os.tmpdir(), "tydora-main.bundle");

  const env = mergeEnvWithoutProxy(process.env);
  env.PATH = shimDir + path.delimiter + (process.env.PATH || "");
  env.TYDORA_REAL_GIT = realGit;

  const psScript = path.join(repoRoot, "deploy", "deploy.ps1");
  console.log(`[deploy] 原样运行 ${psScript}（临时 git shim 仅接管 bundle create，日志：${logPath}）`);

  let proc;
  let abortedReason = "";
  let lastActivity = Date.now();
  let logClosed = false;
  const closeLog = () => { if (!logClosed) { logClosed = true; try { fs.closeSync(logFd); } catch { /* ignore */ } } };

  try {
    proc = spawn(powershellExe(), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript], {
      cwd: repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const onChunk = (chunk) => {
      lastActivity = Date.now();
      try { fs.writeSync(logFd, chunk); } catch { /* ignore */ }
      process.stdout.write(chunk);
    };
    proc.stdout.on("data", onChunk);
    proc.stderr.on("data", onChunk);

    const result = await new Promise((resolve) => {
      const extraTimers = new Set();
      const later = (fn, ms) => { const t = setTimeout(fn, ms); extraTimers.add(t); return t; };
      let settled = false;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearInterval(watchdog);
        clearTimeout(hardTimer);
        for (const t of extraTimers) clearTimeout(t);
        resolve(code ?? -1);
      };
      const watchdog = setInterval(() => {
        const now = Date.now();
        if (now - lastActivity > idleTimeoutMs) {
          abortedReason = `超过 ${Math.round(idleTimeoutMs / 1000)}s 无任何输出，看门狗终止`;
          killProcessTree(proc.pid);
          clearInterval(watchdog);
          later(() => finish(-998), 15000);
        } else if (now - startedAt > overallTimeoutMs) {
          abortedReason = `超过总时限 ${Math.round(overallTimeoutMs / 1000)}s，看门狗终止`;
          killProcessTree(proc.pid);
          clearInterval(watchdog);
          later(() => finish(-997), 15000);
        }
      }, 2000);
      const hardTimer = setTimeout(() => {
        abortedReason = "部署脚本长时间未退出，强制收尾";
        killProcessTree(proc.pid);
        finish(-996);
      }, overallTimeoutMs + 60000);
      proc.on("error", (e) => { abortedReason = e.message; finish(-1); });
      proc.on("close", (code) => later(() => finish(code), 200));
    });

    closeLog();
    const log = fs.readFileSync(logPath, "utf8");
    const doneOk = log.includes("DEPLOY DONE");
    if (result !== 0 || !doneOk || abortedReason) {
      throw new Error(`部署未通过验收：exit=${result}, DEPLOY DONE=${doneOk}${abortedReason ? "，" + abortedReason : ""}（完整日志：${logPath}）`);
    }
    console.log(`\n[deploy] 验收通过：exit=0 且输出包含 DEPLOY DONE（日志：${logPath}）`);
    return { code: 0, logPath };
  } finally {
    closeLog();
    if (proc && proc.exitCode === null) killProcessTree(proc.pid);
    try { fs.rmSync(shimDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* ignore */ }
    for (const suffix of ["", ".lock", ".pack.tmp"]) {
      try {
        const p = bundleTemp + suffix;
        const st = fs.statSync(p);
        if (st.mtimeMs >= startedAt - 5000) fs.unlinkSync(p);
      } catch { /* ignore */ }
    }
  }
}

export function runGitShimCli(rawArgs, { cwd = process.cwd() } = {}) {
  const realGit = resolveRealGit(cwd);
  const args = rawArgs;
  if (args[0] === "bundle" && args[1] === "create") {
    if (args.length < 4) {
      process.stderr.write("git-shim: 用法 git bundle create <target> <rev...>\n");
      process.exitCode = 2;
      return;
    }
    const target = path.resolve(cwd, args[2]);
    const revs = args.slice(3);
    try {
      const out = createVerifiedBundleSync({ realGit, repoRoot: cwd, target, revs });
      process.stdout.write(`git-shim: created and verified bundle ${target} (${out.size} bytes)\n`);
      process.exitCode = 0;
    } catch (e) {
      process.stderr.write(`git-shim: ${e.message}\n`);
      process.exitCode = 1;
    }
    return;
  }
  const r = spawnSync(realGit, args, { cwd, stdio: "inherit", windowsHide: true, timeout: 300000 });
  process.exitCode = r.status ?? (r.error ? 1 : 0);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "git-shim") {
    runGitShimCli(rest);
    return;
  }
  if (cmd === "push") {
    await pushSmart({ remoteName: rest[0] || "origin", branch: rest[1] || undefined });
    return;
  }
  if (cmd === "deploy") {
    await runDeployWrapped({});
    return;
  }
  process.stderr.write("用法：node scripts/git-win-transport.mjs push [remote] [branch] | deploy\n");
  process.exitCode = 2;
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`[git-win-transport] 失败：${err?.message || err}`);
    process.exitCode = 1;
  });
}
