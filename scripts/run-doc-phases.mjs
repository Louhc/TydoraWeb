import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(here, "..");
const modelAlias = "kimi-code/k3.1-pro";
const modelId = "k3.1-pro";
const modelEffort = "high";
const maxEffortPhases = new Map([
  ["docs/yaml-metadata-plan.md", new Set(["P03", "P04"])],
  ["docs/slides-ux-plan.md", new Set(["P02", "P03", "P04"])],
]);
const documentOrder = [
  "docs/blog-title-plan.md",
  "docs/slides-mode-plan.md",
  "docs/yaml-metadata-plan.md",
  "docs/slides-ux-plan.md",
  "docs/tydora-ux-review.md",
];
const workspaceId = process.env.KIMI_DESKTOP_WORKSPACE_ID || "wm_4b55be91-7b69-46b0-9c3e-c7cf3790c73d";
const runsDir = path.join(defaultRoot, "archive", "phase-runs");
const lockPath = path.join(runsDir, "orchestrator.lock");

function phaseStatus(section) {
  return section.match(/^>\s*\*\*Status:\*\*\s*([^\r\n]+)/m)?.[1]?.trim() ?? "Unknown";
}

export function collectPhasePlan(root = defaultRoot) {
  const docsDir = path.join(root, "docs");
  const documents = readdirSync(docsDir)
    .filter((name) => name.endsWith(".md") && name !== "template.md")
    .sort((a, b) => {
      const aIndex = documentOrder.indexOf(`docs/${a}`);
      const bIndex = documentOrder.indexOf(`docs/${b}`);
      return (aIndex < 0 ? documentOrder.length : aIndex) - (bIndex < 0 ? documentOrder.length : bIndex) || a.localeCompare(b);
    });
  const plan = [];

  for (const name of documents) {
    const absolutePath = path.join(docsDir, name);
    const document = path.relative(root, absolutePath).replaceAll("\\", "/");
    const markdown = readFileSync(absolutePath, "utf8");
    const heading = /^###\s+\d+\.\d+\s+Phase\s+(P\d+)[：:][^\r\n]+/gm;
    const matches = [...markdown.matchAll(heading)];

    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const start = match.index;
      const end = matches[index + 1]?.index ?? markdown.length;
      const section = markdown.slice(start, end);
      const title = match[0].replace(/^###\s+\d+\.\d+\s+Phase\s+P\d+[：:]\s*/, "").trim();
      const status = phaseStatus(section);
      plan.push({
        id: match[1],
        title,
        document,
        absolutePath,
        status,
        section: section.trim(),
        skipped: /^(Completed|Skipped)\b/i.test(status),
      });
    }
  }

  return plan;
}

export function phaseThinkingEffort(phase) {
  return maxEffortPhases.get(phase.document)?.has(phase.id) ? "max" : modelEffort;
}

export function buildPhasePrompt(phase, root = defaultRoot) {
  const recovery = phase.recoveryUx014
    ? phase.id === "P03"
      ? "本次是 P05 发现 UX-014 后的回归修复。重新打开 P03，只处理移动端重载后页码已恢复但目标 PDF 未正确滚动和渲染的问题。保留其他已完成改造，不重做整个 Phase；修复后重跑 P03 探针并如实更新 P03 记录。\n\n"
      : "本次是 UX-014 修复后的 P05 复验。先审计 P03 的修复与证据，再重新执行 P05 的整体验收、架构交付和浏览器回归。只有 UX-014 及整体验收实际通过后才能转为 Completed。\n\n"
    : "";
  return `你是 TydoraWeb 的单阶段执行 Agent。工作区是 ${root}。本次只执行 ${phase.document} 中的 Phase ${phase.id}：${phase.title}。

${recovery}强制规则：
1. 先完整阅读 AGENTS.md、${phase.document} 全文，尤其是本 Phase 的目标、范围、技术设计、实施步骤、验收条件，以及前置 Phase 的实际交接记录。遵守项目及子目录 AGENTS.md。
2. 只实施 Phase ${phase.id}，不要提前实施后续 Phase，不要重做已完成 Phase，也不要执行另一份文档中的 Phase。若发现其他 Phase 的问题，只在当前文档中交接记录。若代码或文档已有本 Phase 的中断执行痕迹，先审计现有改动并继续完成，不要重复或回退已完成工作。
3. 全自动完成调查、代码修改和真实验证，不进入 Plan mode，不调用 AskUserQuestion，不启动其他 Kimi 会话或编排器。普通可逆工作直接执行；若确实被阻塞，记录原因并结束，不要等待用户。
4. 保留工作区已有改动，不覆盖、清理或回退他人修改。不要自行 commit、push 或部署，由编排器在每个文档任务的全部 Phase 完成后统一提交、推送和部署。不要操作生产 Vault，不批量修改历史用户文档。
5. 严格遵守该文档的 In Scope / Out of Scope。显示层不得改变原始 Markdown；需要浏览器验证时使用最新代码和临时数据并自行清理运行环境。
6. 完成本 Phase 要求的实现与测试。TS 改动必须通过 npm run typecheck；按文档执行对应构建、自动化测试和浏览器探针。未执行或未通过的项目必须如实记录，不得伪造成功。
7. 持续更新 ${phase.document} 中本 Phase 的 Status、Execution Report、Testing and Verification、Phase Conclusion 及第三章路线图；保留历史执行记录。只有实际完成本 Phase 验收后才能标记 Completed。最后不要修改 orchestrator 脚本或其测试。
8. 最终回复简要列出实际修改、测试和遗留问题。最后一行必须单独输出 PHASE_RESULT: COMPLETED；若未完整完成则输出 PHASE_RESULT: BLOCKED。

当前 Phase 原文如下，仅用于定位；仍以工作区文档全文为准：
${phase.section}`;
}

function resolveCliEntry() {
  if (process.env.KIMI_CLI_ENTRY) {
    const configured = path.resolve(process.env.KIMI_CLI_ENTRY);
    if (!existsSync(configured)) throw new Error(`KIMI_CLI_ENTRY 不存在：${configured}`);
    return configured;
  }

  const candidates = [
    path.join(path.dirname(process.execPath), "node_modules", "@moonshot-ai", "kimi-code", "dist", "main.mjs"),
    path.resolve(path.dirname(process.execPath), "..", "lib", "node_modules", "@moonshot-ai", "kimi-code", "dist", "main.mjs"),
  ];
  const entry = candidates.find((candidate) => existsSync(candidate));
  if (!entry) {
    throw new Error("找不到全局 @moonshot-ai/kimi-code；请设置 KIMI_CLI_ENTRY 为其 dist/main.mjs");
  }
  return entry;
}

function runCli(entry, args) {
  return spawnSync(process.execPath, [entry, ...args], {
    cwd: defaultRoot,
    encoding: "utf8",
    shell: false,
  });
}

function preflight(entry) {
  const version = runCli(entry, ["--version"]);
  if (version.status !== 0) throw new Error(`kimi --version 失败：${version.stderr || version.stdout}`);

  const providers = runCli(entry, ["provider", "list", "--json"]);
  if (providers.status !== 0) throw new Error(`无法读取模型配置：${providers.stderr || providers.stdout}`);
  const model = JSON.parse(providers.stdout).models?.[modelAlias];
  if (!model || model.model !== modelId) throw new Error(`模型别名 ${modelAlias} 未配置或指向错误模型`);
  if (model.defaultEffort !== modelEffort) {
    throw new Error(`${modelAlias} 的默认思考强度为 ${model.defaultEffort ?? "unknown"}，要求 ${modelEffort}`);
  }
  return version.stdout.trim();
}

function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function acquireLock(runId) {
  mkdirSync(runsDir, { recursive: true });
  if (existsSync(lockPath)) {
    let lock;
    try {
      lock = JSON.parse(readFileSync(lockPath, "utf8"));
    } catch {
      lock = null;
    }
    if (lock?.pid && processIsRunning(lock.pid)) {
      throw new Error(`已有编排器正在运行：PID ${lock.pid}，Run ${lock.runId ?? "unknown"}`);
    }
    unlinkSync(lockPath);
  }

  const fd = openSync(lockPath, "wx");
  writeFileSync(fd, JSON.stringify({ pid: process.pid, runId, startedAt: new Date().toISOString() }, null, 2));
  closeSync(fd);
}

function releaseLock() {
  try {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock.pid === process.pid) unlinkSync(lockPath);
  } catch (error) {
    if (error.code !== "ENOENT") console.error(`[orchestrator] 无法释放锁：${error.message}`);
  }
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function appendEvent(file, event) {
  writeFileSync(file, `${JSON.stringify(event)}\n`, { flag: "a" });
}

export function parseRotatedToken(output) {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  return clean.match(/New server token:\s*([^\s]+)/)?.[1] ?? null;
}

function storedDesktopToken() {
  if (process.env.KIMI_DESKTOP_TOKEN) return process.env.KIMI_DESKTOP_TOKEN;
  const home = process.env.KIMI_CODE_HOME || path.join(homedir(), ".kimi-code");
  const tokenFile = path.join(home, "server.token");
  return existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : null;
}

function desktopToken(entry) {
  const result = runCli(entry, ["web", "rotate-token"]);
  if (result.error || result.status !== 0) {
    throw new Error(`无法通过官方 rotate-token 获取 Desktop 认证：${result.error?.message ?? result.stderr}`);
  }
  const token = parseRotatedToken(result.stdout);
  if (!token) throw new Error("rotate-token 输出中未找到新令牌");
  return token;
}

function desktopInstances() {
  const home = process.env.KIMI_CODE_HOME || path.join(homedir(), ".kimi-code");
  const directory = path.join(home, "server", "instances");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        return JSON.parse(readFileSync(path.join(directory, name), "utf8"));
      } catch {
        return null;
      }
    })
    .filter((instance) => instance?.product === "kimi-code-desktop" && instance.port > 0 && processIsRunning(instance.pid))
    .sort((a, b) => (b.started_at ?? 0) - (a.started_at ?? 0));
}

async function connectWithToken(instances, token) {
  for (const instance of instances) {
    const host = ["0.0.0.0", "::", "::1"].includes(instance.host) ? "127.0.0.1" : instance.host;
    const origin = `http://${host}:${instance.port}`;
    try {
      const response = await fetch(`${origin}/api/v1/meta`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const envelope = await response.json();
      if (!response.ok || envelope.code !== 0) continue;
      return {
        origin,
        wsUrl: `${origin.replace(/^http/, "ws")}/api/v1/ws`,
        token,
        owned: false,
        product: "kimi-code-desktop",
        pid: instance.pid,
      };
    } catch {
      // Try the next registered Desktop instance.
    }
  }
  return null;
}

async function connectDesktopServer(entry) {
  const instances = desktopInstances();
  if (!instances.length) throw new Error("未发现正在运行的 Kimi Code Desktop Server");
  const stored = storedDesktopToken();
  if (stored) {
    const server = await connectWithToken(instances, stored);
    if (server) return server;
  }
  const rotated = desktopToken(entry);
  const server = await connectWithToken(instances, rotated);
  if (server) return server;
  throw new Error("Desktop Server 认证或连接失败");
}

async function api(server, route, { method = "GET", body } = {}) {
  const response = await fetch(`${server.origin}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${server.token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const text = await response.text();
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new Error(`${method} ${route} 返回非 JSON，HTTP ${response.status}`);
  }
  if (!response.ok || envelope.code !== 0) {
    throw new Error(`${method} ${route} 失败：HTTP ${response.status}，code=${envelope.code}，${envelope.msg}`);
  }
  return envelope.data;
}

async function validateWorkspace(server) {
  const data = await api(server, "/api/v1/workspaces");
  const workspace = data.items?.find((item) => item.id === workspaceId);
  if (!workspace) throw new Error(`Desktop 工作区 ${workspaceId} 未注册`);
  if (path.resolve(workspace.root) !== defaultRoot) {
    throw new Error(`Desktop 工作区根目录不匹配：${workspace.root}，要求 ${defaultRoot}`);
  }
  if (workspace.kind !== "managed") throw new Error(`工作区 ${workspaceId} 不是 managed 类型`);
  return workspace;
}

async function stopServer() {
  // The Desktop-owned server must stay running after the orchestrator exits.
}

function subscribe(server, sessionId, eventPath) {
  const ws = new WebSocket(server.wsUrl, [`kimi-code.bearer.${server.token}`]);
  let readySettled = false;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const readyTimer = setTimeout(() => {
    if (readySettled) return;
    readySettled = true;
    rejectReady(new Error("订阅 session 超时"));
  }, 30000);

  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "subscribe", request_id: "orchestrator-subscribe", session_id: sessionId }));
  };
  ws.onmessage = (message) => {
    const frame = JSON.parse(message.data.toString());
    appendEvent(eventPath, frame);
    if (frame.session_id && frame.session_id !== sessionId) return;
    if (frame.type === "turns" && !readySettled) {
      readySettled = true;
      clearTimeout(readyTimer);
      resolveReady();
    }
    if (frame.type === "turns.failed" && !readySettled) {
      readySettled = true;
      clearTimeout(readyTimer);
      rejectReady(new Error(`订阅失败：${frame.code} ${frame.msg}`));
    }
  };
  ws.onerror = () => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    rejectReady(new Error("session WebSocket 连接失败"));
  };
  ws.onclose = () => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    rejectReady(new Error("session WebSocket 在订阅完成前关闭"));
  };
  return { ws, ready };
}

async function waitForTurn(server, sessionId, promptId) {
  while (true) {
    const data = await api(server, `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=10`);
    const turn = data.turns?.find((candidate) => candidate.items?.some((item) =>
      item.type === "user_message" && item.prompt_ids?.includes(promptId)));
    if (turn?.status === "ended") return turn;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

export function quotaKindFromError(error) {
  const message = typeof error === "string"
    ? error
    : [error?.message, error?.reason, error?.msg].filter(Boolean).join(" ");
  if (/5-hour usage limit/i.test(message)) return "limit5h";
  if (/weekly \(7-day\) usage limit/i.test(message)) return "limit7d";
  if (/monthly usage limit for this billing cycle/i.test(message)) return "monthTotal";
  return null;
}

export function selectQuotaReset(usage, kind, now = Date.now()) {
  if (usage?.kind !== "ok") return null;
  const source = usage.quota?.usages;
  const usages = Array.isArray(source)
    ? source.map((entry) => [entry.key ?? entry.kind ?? entry.type ?? entry.name, entry])
    : Object.entries(source ?? {});
  const futureReset = ([, entry]) => {
    if (!entry?.resetAt) return false;
    const timestamp = Date.parse(entry.resetAt);
    return Number.isFinite(timestamp) && timestamp > now;
  };
  const exact = usages
    .filter(([key]) => key === kind)
    .filter(futureReset)
    .map(([, entry]) => entry.resetAt)
    .sort();
  if (exact.length) return exact[0];
  if (kind === "monthTotal") {
    const monthly = usages
      .filter(([key]) => key === "monthCode")
      .filter(futureReset)
      .map(([, entry]) => entry.resetAt)
      .sort();
    if (monthly.length) return monthly[0];
  }
  return null;
}

async function waitForQuotaReset(server, kind, onWait) {
  let usage = null;
  try {
    usage = await api(server, "/api/v1/oauth/usage");
  } catch {
    // Fall back to a conservative retry interval when account usage is unavailable.
  }
  const resetAt = selectQuotaReset(usage, kind);
  const fallbackMs = kind === "limit5h" ? 5 * 60 * 1000 : kind === "limit7d" ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
  const nextAttemptAt = resetAt
    ? new Date(Date.parse(resetAt) + 5000).toISOString()
    : new Date(Date.now() + fallbackMs).toISOString();
  await onWait({ resetAt, nextAttemptAt });
  let remaining = Date.parse(nextAttemptAt) - Date.now();
  while (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(remaining, 60 * 60 * 1000)));
    remaining = Date.parse(nextAttemptAt) - Date.now();
  }
  return { resetAt, nextAttemptAt };
}

async function waitForSessionSettled(server, sessionId) {
  while (true) {
    const data = await api(server, `/api/v1/sessions/${sessionId}:wait`, {
      method: "POST",
      body: { timeout_ms: 15000 },
    });
    if (data.pending_interactions?.length) {
      throw new Error(`session ${sessionId} 出现未处理的人工交互`);
    }
    if (data.session?.activity !== "turn") {
      const history = await api(server, `/api/v1/sessions/${sessionId}/agents/main/turns?page_size=50`);
      return history.turns ?? [];
    }
  }
}

async function runPhaseTurn(server, sessionId, text, thinking = modelEffort) {
  try {
    const promptId = `phase-${randomUUID()}`;
    const prompt = await api(server, `/api/v1/sessions/${sessionId}/prompts`, {
      method: "POST",
      body: {
        prompt_id: promptId,
        content: [{ type: "text", text }],
        model: modelAlias,
        thinking,
        permission_mode: "auto",
        plan_mode: false,
      },
    });
    if (prompt.status === "blocked" || prompt.status === "failed") {
      return { outcome: "failed", end_reason: "blocked", error: { message: `Phase prompt 未启动，status=${prompt.status}` } };
    }
    const target = await waitForTurn(server, sessionId, promptId);
    if (target.outcome !== "completed") return target;
    const turns = await waitForSessionSettled(server, sessionId);
    const latest = turns.filter((turn) => turn.kind === "agent").at(-1) ?? target;
    return { ...latest, phaseResult: turnsAssistantResult(turns) };
  } catch (error) {
    if (quotaKindFromError(error)) {
      return { outcome: "failed", end_reason: "error", error: { message: error.message } };
    }
    throw error;
  }
}

export function turnAssistantResult(turn) {
  const text = (turn.items ?? [])
    .filter((item) => item.type === "assistant_message")
    .map((item) => item.text)
    .join("\n");
  const matches = [...text.matchAll(/PHASE_RESULT:\s*(COMPLETED|BLOCKED)/g)];
  return matches.at(-1)?.[1] ?? null;
}

export function turnsAssistantResult(turns) {
  return turns.map((turn) => turnAssistantResult(turn)).filter(Boolean).at(-1) ?? null;
}

async function executePhase(server, phase, runDir, { onSession, onQuota }) {
  const base = `${phase.document.replace(/[^a-z0-9]+/gi, "-")}-${phase.id}`;
  const eventPath = path.join(runDir, `${base}.jsonl`);
  const title = `[Auto] ${path.basename(phase.document, ".md")} ${phase.id} ${phase.title}`;
  const effort = phaseThinkingEffort(phase);
  const session = await api(server, "/api/v1/sessions", {
    method: "POST",
    body: {
      workspace_id: workspaceId,
      metadata: { cwd: defaultRoot },
      title,
      agent_config: {
        model: modelAlias,
        thinking: effort,
        permission_mode: "auto",
        plan_mode: false,
      },
    },
  });
  if (session.workspace_id !== workspaceId) {
    throw new Error(`session ${session.id} 属于 ${session.workspace_id}，不是目标 Desktop 工作区`);
  }
  await onSession(session);

  const subscription = subscribe(server, session.id, eventPath);
  const quotaWaits = [];
  let promptText = phase.prompt ?? buildPhasePrompt(phase);
  try {
    await subscription.ready;
    while (true) {
      const turn = await runPhaseTurn(server, session.id, promptText, effort);
      const quotaKind = turn.outcome !== "completed" ? quotaKindFromError(turn.error) : null;
      if (quotaKind) {
        const attempt = quotaWaits.length + 1;
        const wait = { kind: quotaKind, attempt, startedAt: new Date().toISOString(), message: turn.error.message };
        quotaWaits.push(wait);
        await onQuota({ status: "waiting_for_quota", ...wait });
        const reset = await waitForQuotaReset(server, quotaKind, async (schedule) => {
          Object.assign(wait, schedule);
          await onQuota({ status: "waiting_for_quota", ...wait });
        });
        Object.assign(wait, reset, { finishedAt: new Date().toISOString() });
        await onQuota({ status: "running", ...wait });
        promptText = `刚才当前 Phase 因账户 ${quotaKind} 限额耗尽而中断。现在已到重试时间。请保留并审计现有代码、文档和会话上下文，从中断处继续完成当前 Phase，不要重做已完成工作，不要执行其他 Phase。完成后仍按最初要求更新文档并输出 PHASE_RESULT。`;
        continue;
      }
      return {
        sessionId: session.id,
        workspaceId: session.workspace_id,
        code: turn.outcome === "completed" ? 0 : 1,
        turnOutcome: turn.outcome,
        turnEndReason: turn.end_reason ?? null,
        turnError: turn.error?.message ?? null,
        result: turn.phaseResult ?? turnAssistantResult(turn),
        quotaResumeCount: quotaWaits.length,
        quotaWaits,
        eventPath,
      };
    }
  } finally {
    subscription.ws.close();
  }
}

function gitResult(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: defaultRoot,
    encoding: "utf8",
    shell: false,
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args.join(" ")} 失败：${result.error?.message ?? result.stderr ?? result.stdout}`);
  }
  return result.stdout;
}

function fingerprint(relativePath) {
  try {
    return createHash("sha256").update(readFileSync(path.join(defaultRoot, relativePath))).digest("hex");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function worktreeSnapshot() {
  const split = (output) => output.split("\0").filter(Boolean);
  const tracked = split(gitResult(["diff", "--name-only", "-z", "HEAD", "--"]));
  const untracked = split(gitResult(["ls-files", "--others", "--exclude-standard", "-z"]));
  return Object.fromEntries([...new Set([...tracked, ...untracked])].sort().map((file) => [file, fingerprint(file)]));
}

export function changedPathsSinceSnapshot(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((file) => before[file] !== after[file])
    .sort();
}

function resumedTaskSnapshot() {
  const preserved = new Set([
    "AGENTS.md",
    "docs/template.md",
    "docs/frontmatter-dashboard-implementation-plan.md",
    "docs/paper-notes-plan.md",
    "docs/paper-reader-ssg-react-islands-plan.md",
    "docs/web-version-plan.md",
  ]);
  return Object.fromEntries(Object.entries(worktreeSnapshot()).filter(([file]) => preserved.has(file)));
}

function taskCommitMessage(document) {
  const subjects = {
    "docs/blog-title-plan.md": "feat(blog): 完成博客标题规范化",
    "docs/tydora-ux-review.md": "feat(ux): 完成用户体验优化与架构评估",
    "docs/slides-mode-plan.md": "feat(slides): 实现 Slides 文档与演示模式",
    "docs/yaml-metadata-plan.md": "feat(metadata): 统一 YAML 元数据与标签体系",
    "docs/slides-ux-plan.md": "feat(slides): 重构演示文稿用户体验",
  };
  return {
    subject: subjects[document] ?? "feat: 完成文档任务",
    body: `- 完成 ${document} 的全部 Phase\n- 通过任务记录的构建、测试与整体验收`,
  };
}

function commitTask(document, before) {
  const paths = changedPathsSinceSnapshot(before, worktreeSnapshot());
  if (paths.length) gitResult(["add", "-A", "--", ...paths]);
  const staged = gitResult(["diff", "--cached", "--name-only"]).split(/\r?\n/).filter(Boolean);
  const unexpected = staged.filter((file) => !paths.includes(file));
  if (unexpected.length) throw new Error(`暂存区包含非本任务文件：${unexpected.join(", ")}`);
  const message = taskCommitMessage(document);
  gitResult(["commit", ...(paths.length ? [] : ["--allow-empty"]), "-m", message.subject, "-m", message.body]);
  return { hash: gitResult(["rev-parse", "HEAD"]).trim(), paths, subject: message.subject };
}

function runDelivery(command, args, logFile, env) {
  const result = spawnSync(command, args, {
    cwd: defaultRoot,
    env,
    encoding: "utf8",
    shell: false,
    maxBuffer: 50 * 1024 * 1024,
    timeout: 30 * 60 * 1000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  writeFileSync(logFile, output);
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} 失败：${result.error?.message ?? output.slice(-3000)}`);
  }
  return output;
}

export function deploymentOutputPassed(output) {
  const routes = ["/", "/edit/", "/demo/", "/demo/edit/"];
  return output.includes("DEPLOY DONE") && routes.every((route) => {
    const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped}\\s+->\\s+200\\s*$`, "m").test(output);
  });
}

export function runNativePush(logFile) {
  const statusFile = `${logFile}.exitcode`;
  for (const file of [logFile, statusFile]) {
    if (existsSync(file)) unlinkSync(file);
  }
  const quote = (value) => `'${value.replaceAll("'", "''")}'`;
  const inner = [
    `Set-Location ${quote(defaultRoot)}`,
    `git push origin main > ${quote(logFile)} 2>&1`,
    "$code = $LASTEXITCODE",
    `[IO.File]::WriteAllText(${quote(statusFile)}, [string]$code)`,
    "exit $code",
  ].join("; ");
  const command = `powershell.exe -NoProfile -Command "${inner}"`;
  const outer = `$r = ([wmiclass]'Win32_Process').Create(${quote(command)}); if ($r.ReturnValue -ne 0) { exit $r.ReturnValue }; $deadline = (Get-Date).AddMinutes(25); while (-not (Test-Path ${quote(statusFile)})) { if ((Get-Date) -gt $deadline) { exit 124 }; Start-Sleep -Seconds 1 }; exit [int](Get-Content ${quote(statusFile)})`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", outer], {
    cwd: defaultRoot,
    encoding: "utf8",
    shell: false,
    timeout: 30 * 60 * 1000,
  });
  const output = existsSync(logFile) ? readFileSync(logFile, "utf16le").replace(/^\uFEFF/, "") : "";
  if (result.error || result.status !== 0) {
    throw new Error(`WMI 原生 PowerShell push 失败：${result.error?.message ?? result.stderr ?? output}`);
  }
  return output;
}

function pushAndDeploy(document, runDir) {
  const base = path.basename(document, ".md");
  const pushOutput = runNativePush(path.join(runDir, `${base}-push.log`));
  const deployEnv = { ...process.env };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
    delete deployEnv[key];
  }
  const deployOutput = runDelivery(
    "C:/Windows/System32/OpenSSH/ssh.exe",
    [
      "-i", process.env.ALIYUN_KEY || path.join(homedir(), ".ssh", "aliyun"),
      "-o", "BatchMode=yes",
      "-o", "ConnectTimeout=10",
      "root@120.77.70.138",
      "rm -f /root/upload/tydora-main.bundle && bash /root/upload/deploy-remote.sh",
    ],
    path.join(runDir, `${base}-deploy.log`),
    deployEnv,
  );
  if (!deploymentOutputPassed(deployOutput)) {
    throw new Error(`${document} 部署输出缺少 DEPLOY DONE 或四路由 200，详见 ${base}-deploy.log`);
  }
  return { document, commit: gitResult(["rev-parse", "HEAD"]).trim(), pushed: true, deployed: true, verified: true, pushOutput: pushOutput.slice(-1000), deployOutput: deployOutput.slice(-3000) };
}

async function cancelSession(sessionId) {
  const entry = resolveCliEntry();
  const server = await connectDesktopServer(entry);
  await api(server, `/api/v1/sessions/${sessionId}:cancel`, {
    method: "POST",
    body: { include_background: true },
  });
  console.log(`[orchestrator] 已取消冗余 session ${sessionId}，保留其提交与推送结果。`);
}

async function waitSessionAndContinue(sessionId) {
  const entry = resolveCliEntry();
  const server = await connectDesktopServer(entry);
  console.log(`[orchestrator] 等待现有 Desktop session ${sessionId} 完全空闲，不创建重复 Phase session。`);
  await waitForSessionSettled(server, sessionId);
  console.log(`[orchestrator] 现有 session ${sessionId} 已空闲，重新核对文档并续跑。`);
  return main();
}

async function watchCurrentAndResume(pid, stateFile) {
  console.log(`[quota-watch] 监视现有编排器 PID ${pid}，正常完成或非限额失败时不会重启。`);
  while (processIsRunning(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  if (state.status === "completed") {
    console.log("[quota-watch] 现有流程已全部完成，无需续跑。");
    return;
  }
  if (state.status === "failed" && quotaKindFromError(state.failure)) {
    console.log(`[quota-watch] 检测到可重置限额：${state.failure.reason}；交给新版编排器等待并续跑。`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return main();
  }
  throw new Error(`现有流程已退出，但不是可自动续跑的限额失败：${state.status} ${state.failure?.reason ?? ""}`);
}

async function deliverTaskWithSession(document) {
  const entry = resolveCliEntry();
  const cliVersion = preflight(entry);
  const runId = `delivery-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const runDir = path.join(runsDir, runId);
  acquireLock(runId);
  mkdirSync(runDir, { recursive: true });
  let server;
  try {
    server = await connectDesktopServer(entry);
    await validateWorkspace(server);
    const remainingChanges = process.argv.includes("--remaining-changes");
    const phase = {
      id: "DELIVERY",
      document,
      title: remainingChanges ? "提交剩余工作区修改并推送" : "修正统一提交并完成推送部署",
      prompt: remainingChanges ? `你是 TydoraWeb 的独立交付 Agent。用户已明确要求把当前工作区剩余的其他修改也 push。

要求：
1. 先阅读 AGENTS.md 并检查 git status 与剩余 diff。当前剩余修改均已获得用户提交授权，包括 AGENTS.md、deploy/nginx/homepage.conf、docs/slides-mode-plan.md、docs/template.md 和历史文档删除。不要执行新的产品 Phase，不要部署。
2. 逐项审核剩余文件，使用 Conventional Commits 中文主题和分条正文做一次统一提交，不要改动提交内容本身，不要混入 archive 下的诊断日志或临时文件。
3. 使用 WMI 独立原生 PowerShell 方式 push，参考 scripts/run-doc-phases.mjs 的 runNativePush。不要在 Kimi MSYS2 进程中直接 push。
4. 核对本地 HEAD 与远端 main 完全一致；不要把 PowerShell 的 NativeCommandError 文案单独当作成功依据。
5. 最终列出提交哈希、包含文件、远端核对结果，明确说明未执行部署。最后一行单独输出 PHASE_RESULT: COMPLETED；失败则输出 PHASE_RESULT: BLOCKED。` : `你是 TydoraWeb 的独立交付 Agent。请全自主完成 ${document} 的任务交付，不要执行其他文档或新的产品 Phase。

背景：P05 已完成，但上一次统一提交 8613b89ad262c9756cb656e3796d10aceaa710dcf49ec87a41f265f223bf23d0 只包含文档和部分截图，遗漏了此前多次运行产生的 UX 产品代码、探针和测试。该提交尚未成功 push，不能部署不完整内容。

要求：
1. 阅读 AGENTS.md、${document} 和当前 Git 状态，核对 8613b89 尚未进入远端 main。保留所有用户既有修改，不得混入 AGENTS.md、deploy/nginx/homepage.conf、docs/slides-mode-plan.md、docs/template.md 及历史文档删除。
2. 补齐属于本 UX 任务及编排器的改动，使用 git commit --amend 修正同一个任务提交，不新增逐 Phase 提交。提交信息保持 feat(ux): 完成用户体验优化与架构评估。更新文档中的实际交付记录，说明补齐提交与部署结果。
3. 推送使用已验证可用的 WMI 独立原生 PowerShell 方式，参考 scripts/run-doc-phases.mjs 的 runNativePush；不要在 Kimi MSYS2 进程中直接 push，不要因 stderr 中的 PowerShell NativeCommandError 文案误判成功，必须核对远端 main 与本地提交一致。
4. 部署直接使用 Windows OpenSSH 调用 root@120.77.70.138，先删除 /root/upload/tydora-main.bundle，再执行 /root/upload/deploy-remote.sh，让服务器拉取刚推送的 origin/main。不要用本地 git bundle。
5. 验证 DEPLOY DONE、四路由 200、prod/demo rebuild ok、鉴权与重定向。若失败不得宣称完成。
6. 最终回复列出 amend 后提交、远端核对、部署结果和未包含文件，最后一行单独输出 PHASE_RESULT: COMPLETED；无法完成则输出 PHASE_RESULT: BLOCKED。`,
    };
    const execution = await executePhase(server, phase, runDir, {
      onSession: async (session) => {
        console.log(`[orchestrator] DELIVERY SESSION ${session.id} workspace=${session.workspace_id}`);
      },
      onQuota: async (quota) => {
        console.log(`[orchestrator] DELIVERY QUOTA status=${quota.status} kind=${quota.kind}`);
      },
    });
    console.log(`[orchestrator] DELIVERY RESULT ${execution.result}; turn=${execution.turnOutcome}; cli=${cliVersion}`);
    if (execution.code !== 0 || execution.result !== "COMPLETED") {
      throw new Error(`独立交付 session 未完成：${execution.result ?? execution.turnError ?? "unknown"}`);
    }
  } finally {
    await stopServer();
    releaseLock();
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const recoveryUx014 = process.argv.includes("--recover-ux014");
  const onlyIndex = process.argv.indexOf("--only-phase");
  const onlyDocument = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
  const onlyId = onlyIndex >= 0 ? process.argv[onlyIndex + 2] : null;
  const onlyPlanIndex = process.argv.indexOf("--only-document");
  const onlyPlanDocument = onlyPlanIndex >= 0 ? process.argv[onlyPlanIndex + 1] : null;
  const entry = resolveCliEntry();
  const plan = onlyPlanDocument
    ? collectPhasePlan().filter((phase) => phase.document === onlyPlanDocument)
    : onlyDocument && onlyId
      ? collectPhasePlan()
        .filter((phase) => phase.document === onlyDocument && phase.id === onlyId)
        .map((phase) => ({ ...phase, skipped: false }))
      : recoveryUx014
        ? collectPhasePlan()
          .filter((phase) => phase.document === "docs/tydora-ux-review.md" && ["P03", "P05"].includes(phase.id))
          .map((phase) => ({ ...phase, skipped: false, recoveryUx014: true }))
        : collectPhasePlan();
  const pending = plan.filter((phase) => !phase.skipped);
  const cliVersion = preflight(entry);

  console.log(`[orchestrator] Kimi Code ${cliVersion}; model=${modelAlias}; effort=${modelEffort}; workspace=${workspaceId}`);
  for (const phase of plan) {
    console.log(`[orchestrator] ${phase.skipped ? "SKIP" : "QUEUE"} ${phase.document} ${phase.id} [${phase.status}] ${phase.title}`);
  }
  if (!pending.length) {
    console.log("[orchestrator] 没有待执行 Phase。");
    return;
  }
  if (dryRun) {
    const server = await connectDesktopServer(entry);
    try {
      const workspace = await validateWorkspace(server);
      console.log(`[orchestrator] Desktop 工作区验证通过：${workspace.id} root=${workspace.root}`);
      console.log(`[orchestrator] Dry run：将串行创建 ${pending.length} 个 Desktop 自动会话，本次未创建任何会话。`);
    } finally {
      await stopServer(server);
    }
    return;
  }

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(runsDir, runId);
  acquireLock(runId);
  mkdirSync(runDir, { recursive: true });
  const statePath = path.join(runDir, "state.json");
  let server;
  const state = {
    runId,
    pid: process.pid,
    status: "running",
    mode: "desktop-owned-server-api",
    workspaceId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    cliVersion,
    modelAlias,
    modelId,
    modelEffort,
    taskDeliveries: [],
    phases: plan.map((phase) => ({
      id: phase.id,
      document: phase.document,
      title: phase.title,
      initialStatus: phase.status,
      status: phase.skipped ? "skipped" : "pending",
      sessionId: null,
      workspaceId: null,
      turnOutcome: null,
      thinking: phaseThinkingEffort(phase),
      result: null,
    })),
  };
  writeJson(statePath, state);
  console.log(`[orchestrator] Run ${runId} 已启动；状态：${path.relative(defaultRoot, statePath)}`);

  try {
    server = await connectDesktopServer(entry);
    await validateWorkspace(server);
    state.server = { origin: server.origin, wsUrl: server.wsUrl, product: server.product, pid: server.pid, owned: false };
    writeJson(statePath, state);

    const taskBaselines = new Map();
    let resumeDirtyTask = process.argv.includes("--resume-dirty-task");
    for (const phase of plan) {
      const item = state.phases.find((candidate) => candidate.document === phase.document && candidate.id === phase.id);
      if (phase.skipped) continue;
      if (!taskBaselines.has(phase.document)) {
        taskBaselines.set(phase.document, resumeDirtyTask ? resumedTaskSnapshot() : worktreeSnapshot());
        resumeDirtyTask = false;
      }
      item.status = "running";
      item.startedAt = new Date().toISOString();
      writeJson(statePath, state);
      console.log(`[orchestrator] START ${phase.document} ${phase.id}: ${phase.title}`);

      const execution = await executePhase(server, phase, runDir, {
        onSession: async (session) => {
          item.sessionId = session.id;
          item.workspaceId = session.workspace_id;
          item.thinking = phaseThinkingEffort(phase);
          writeJson(statePath, state);
          console.log(`[orchestrator] DESKTOP SESSION ${phase.document} ${phase.id} session=${session.id} workspace=${session.workspace_id} thinking=${phaseThinkingEffort(phase)}`);
        },
        onQuota: async (quota) => {
          item.status = quota.status;
          item.quota = quota;
          item.quotaWaits = Math.max(item.quotaWaits ?? 0, quota.attempt);
          writeJson(statePath, state);
          console.log(`[orchestrator] QUOTA ${phase.document} ${phase.id} status=${quota.status} kind=${quota.kind} attempt=${quota.attempt}`);
        },
      });
      Object.assign(item, {
        sessionId: execution.sessionId,
        workspaceId: execution.workspaceId,
        turnOutcome: execution.turnOutcome,
        turnEndReason: execution.turnEndReason,
        turnError: execution.turnError,
        result: execution.result,
        quotaResumeCount: execution.quotaResumeCount,
        quotaWaits: execution.quotaWaits,
        events: path.relative(defaultRoot, execution.eventPath),
        finishedAt: new Date().toISOString(),
      });
      const latest = collectPhasePlan().find((candidate) => candidate.document === phase.document && candidate.id === phase.id);
      item.documentStatus = latest?.status ?? "Missing";
      const passed = execution.code === 0 && execution.result === "COMPLETED" && /^Completed\b/i.test(latest?.status ?? "");
      item.status = passed ? "completed" : "failed";
      writeJson(statePath, state);

      if (!passed) {
        state.status = "failed";
        state.failure = {
          document: phase.document,
          phase: phase.id,
          reason: execution.code !== 0
            ? `turn=${execution.turnOutcome}/${execution.turnEndReason ?? "unknown"} ${execution.turnError ?? ""}`
            : execution.result !== "COMPLETED"
              ? `Phase 结果为 ${execution.result ?? "missing"}`
              : `文档 Status 为 ${latest?.status ?? "Missing"}，不是 Completed`,
        };
        state.finishedAt = new Date().toISOString();
        writeJson(statePath, state);
        throw new Error(`${phase.document} ${phase.id} 未通过：${state.failure.reason}；后续 Phase 已停止`);
      }
      item.status = "completed";
      writeJson(statePath, state);

      const taskPhases = collectPhasePlan().filter((candidate) => candidate.document === phase.document);
      const taskComplete = taskPhases.every((candidate) => candidate.skipped);
      const delivered = state.taskDeliveries.some((delivery) => delivery.document === phase.document);
      if (taskComplete && !delivered) {
        state.delivery = { document: phase.document, status: "committing", startedAt: new Date().toISOString() };
        writeJson(statePath, state);
        const commit = commitTask(phase.document, taskBaselines.get(phase.document));
        console.log(`[orchestrator] COMMIT ${phase.document} ${commit.hash} ${commit.subject}`);
        state.delivery = { document: phase.document, status: "pushing-and-deploying", commit };
        writeJson(statePath, state);
        console.log(`[orchestrator] DELIVERY ${phase.document} push + deploy`);
        const delivery = pushAndDeploy(phase.document, runDir);
        state.taskDeliveries.push(delivery);
        state.delivery = { ...delivery, status: "completed", finishedAt: new Date().toISOString() };
        writeJson(statePath, state);
        console.log(`[orchestrator] DEPLOYED ${phase.document} ${delivery.commit}`);
      }
      console.log(`[orchestrator] DONE ${phase.document} ${phase.id}`);
    }
    state.status = "completed";
    state.finishedAt = new Date().toISOString();
    writeJson(statePath, state);
    console.log(`[orchestrator] 全部 ${pending.length} 个待执行 Phase 已完成。`);
  } catch (error) {
    if (state.status !== "failed") {
      state.status = "failed";
      state.finishedAt = new Date().toISOString();
      state.failure = { reason: error.message };
      writeJson(statePath, state);
    }
    console.error(`[orchestrator] FAILED ${error.message}`);
    process.exitCode = 1;
  } finally {
    await stopServer(server);
    releaseLock();
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) {
  const cancelIndex = process.argv.indexOf("--cancel-session");
  const deliveryIndex = process.argv.indexOf("--delivery-session");
  const waitSessionIndex = process.argv.indexOf("--wait-session");
  const watchIndex = process.argv.indexOf("--watch-current");
  const action = cancelIndex >= 0
    ? cancelSession(process.argv[cancelIndex + 1])
    : deliveryIndex >= 0
      ? deliverTaskWithSession(process.argv[deliveryIndex + 1])
      : waitSessionIndex >= 0
        ? waitSessionAndContinue(process.argv[waitSessionIndex + 1])
        : watchIndex >= 0
          ? watchCurrentAndResume(Number(process.argv[watchIndex + 1]), path.resolve(process.argv[watchIndex + 2]))
          : main();
  action.catch((error) => {
    console.error(`[orchestrator] ${error.stack || error.message}`);
    process.exitCode = 1;
  });
}
