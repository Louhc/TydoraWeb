/**
 * 统一全量构建脚本：
 * 生成本次构建唯一 TYDORA_BUILD_ID，同时注入前端 Vite bundle 与后端 server/dist/build-id.json，
 * 用于在部署新版本后立即拦截未刷新的旧浏览器标签页写请求（426 Upgrade Required）。
 */
import { execSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function resolveBuildId() {
  if (process.env.TYDORA_BUILD_ID) return process.env.TYDORA_BUILD_ID;
  let sha = "local";
  try {
    sha = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .trim() || "local";
  } catch {
    // ignore
  }
  const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  return `${sha}-${stamp}`;
}

const buildId = resolveBuildId();
const env = { ...process.env, TYDORA_BUILD_ID: buildId };
console.log(`[build-all] TYDORA_BUILD_ID=${buildId}`);

function runNodeScript(scriptPath, extraArgs = []) {
  const res = spawnSync(process.execPath, [scriptPath, ...extraArgs], {
    cwd: root,
    env,
    stdio: "inherit",
    shell: false,
  });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

runNodeScript(path.join(root, "node_modules", "vite", "bin", "vite.js"), ["build"]);
runNodeScript(path.join(here, "build-server-shared.mjs"));
