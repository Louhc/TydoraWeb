// 只读 dry-run 规划器：读扫描存证，按「领域＋ subtype」两级标签方案生成逐篇对比表。
// 不接触服务器；输出 archive/tag-dryrun-plan-20261206.md 供确认。
import { readFileSync, writeFileSync } from "node:fs";

const rows = readFileSync("archive/tag-dryrun-scan-20261206.jsonl", "utf8")
  .replace(/^\uFEFF/, "")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((r) => r.slug);

function propose(r) {
  const s = r.slug;
  const flags = [];
  let tags;
  if (r.vault === "demo") {
    if (s === "new") tags = ["测试"];
    else if (s === "tydora格式与dev工作流") tags = ["文档", "格式"];
    else if (s === "日语与排版示例") tags = ["日本語", "示例"];
    else if (s === "格式总览") tags = ["格式", "示例"];
    else tags = ["测试"];
  } else if (s.startsWith("English/Jackie")) tags = ["英语", "影视"];
  else if (s === "English/index") tags = ["英语", "索引"];
  else if (s.startsWith("English/toefl/comp")) tags = ["英语", "TOEFL", "写作"];
  else if (s === "English/toefl/邮件常用句式") tags = ["英语", "TOEFL", "写作"];
  else if (s === "English/toefl") tags = ["英语", "TOEFL"];
  else if (s.startsWith("Fitness")) tags = ["健身", "力量训练"];
  else if (s.startsWith("crypto/Linear Algebra")) tags = ["密码学", "数学", "线性代数"];
  else if (s === "crypto/Poseidon Hash") tags = ["密码学", "ZK", "哈希"];
  else if (s.startsWith("crypto/Proactive")) tags = ["密码学", "秘密分享"];
  else if (s === "crypto/R1CS") tags = ["密码学", "ZK"];
  else if (s.startsWith("crypto/Railgun")) tags = ["密码学", "ZK"];
  else if (s === "hk") tags = ["生活", "旅行"];
  else if (s === "test") tags = ["测试"];
  else if (s === "untitled 1") tags = ["申请", "自我介绍"];
  else if (s === "untitled 2" || s === "untitled") {
    tags = ["图像"];
    flags.push("内容仅图片/不明，标签为保守猜测，建议人工确认");
  } else if (s === "日本語/daily/template") tags = ["日本語", "模板"];
  else if (s.startsWith("日本語/daily")) tags = ["日本語", "日记"];
  else if (s === "日本語/index") tags = ["日本語", "索引"];
  else if (s === "日本語/prompt for notes") tags = ["日本語", "模板"];
  else if (s.startsWith("日本語/songs")) tags = ["日本語", "歌词"];
  else if (s === "日本語/り结尾的副词") tags = ["日本語", "语法"];
  else if (s.startsWith("日本語/素材")) tags = ["日本語", "素材"];
  else if (s.startsWith("日本語/銀河鉄道の夜")) tags = ["日本語", "文学"];
  else if (s.startsWith("日本語/＜アニメ＞")) tags = ["日本語", "动画"];
  else if (s.startsWith("日本語/＜ラノベ＞")) tags = ["日本語", "轻小说"];
  else if (s.startsWith("日本語/＜漫画＞")) tags = ["日本語", "漫画"];
  else if (s === "特別編") tags = ["日本語", "语言游戏"];
  else if (s.startsWith("Ａｐｐ")) tags = ["申请", "PhD"];
  else {
    tags = [];
    flags.push("未匹配规则，需人工定标签");
  }
  if (r.head === "") flags.push("正文为空，追加后 body 仅含标签行");
  return { tags, flags };
}

const plan = rows.map((r) => ({ ...r, ...propose(r) }));

const lines = [];
lines.push("# 加标签 dry-run 对比表（2026-12-06，只读规划，未改任何笔记）");
lines.push("");
lines.push("方案：两级标签「领域＋子类型」；仅在正文末尾追加一行 `#标签1 #标签2`（空行分隔），");
lines.push("不删除/不修改任何现有字符与现有标签；protected 两库皆空。");
lines.push("现有标签口径 = 线上 shared 解析器 extractTagsFromMarkdown（frontmatter + 正文 #tag）。");
lines.push("");
lines.push("| 库 | slug | 现有标签 | 拟追加 | 备注 |");
lines.push("|---|---|---|---|---|");
for (const p of plan) {
  lines.push(
    `| ${p.vault} | ${p.slug} | ${p.tags.length ? p.tags.join(" ") : "（无）"} | ${p.tags.length ? p.tags.map((t) => "#" + t).join(" ") : "（待定）"} | ${p.flags.join("；") || ""} |`,
  );
}
lines.push("");
const groups = new Map();
for (const p of plan) {
  const key = `${p.vault} :: ${p.tags.join(" ") || "待定"}`;
  groups.set(key, (groups.get(key) || 0) + 1);
}
lines.push("## 分组统计");
lines.push("");
for (const [k, n] of [...groups.entries()].sort()) lines.push(`- ${k} × ${n}`);
lines.push("");
lines.push(`合计 ${plan.length} 篇；需人工确认 ${plan.filter((p) => p.flags.length).length} 篇。`);
writeFileSync("archive/tag-dryrun-plan-20261206.md", lines.join("\n"), "utf8");
console.log(`plan rows=${plan.length} flagged=${plan.filter((p) => p.flags.length).length}`);
for (const [k, n] of [...groups.entries()].sort()) console.log(`${k} × ${n}`);

// 执行清单（用户确认：只 prod；跳过 untitled/untitled 2/English/index 三篇存疑）
const SKIP = new Set(["untitled", "untitled 2", "English/index"]);
const manifest = plan
  .filter((p) => p.vault === "prod" && !SKIP.has(p.slug) && p.tags.length)
  .map((p) => ({ slug: p.slug, tags: p.tags, line: p.tags.map((t) => "#" + t).join(" ") }));
writeFileSync(
  "archive/tag-apply-manifest-20261206.jsonl",
  manifest.map((m) => JSON.stringify(m)).join("\n") + "\n",
  "utf8",
);
console.log(`manifest rows=${manifest.length}`);
