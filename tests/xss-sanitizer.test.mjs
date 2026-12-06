import test from "node:test";
import assert from "node:assert/strict";
import { renderTydoraMarkdown } from "../server/dist/shared.mjs";

test("blocks entity-obfuscated, slash-separated, tag, and CSS XSS vectors", () => {
  const vectors = [
    '<a href="jav&#x61;script:alert(1)">hex-entity</a>',
    '<a href="&#106;avascript:alert(1)">dec-entity</a>',
    '<a href="javascript&#58;alert(1)">colon-entity</a>',
    '<a href="java&#x09;script:alert(1)">tab-entity</a>',
    '<a href="vbscript:msgbox(1)">vbs</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data-html</a>',
    "<svg/onload=alert(1)>",
    "<img/src=x/onerror=alert(1)>",
    '<img src="x" onerror="alert(1)">',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
    '<object data="javascript:alert(1)"></object>',
    '<embed src="javascript:alert(1)">',
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
    '<span style="position:fixed;inset:0;background:url(javascript:alert(1))">overlay</span>',
    '<input type="text" onfocus="alert(1)" autofocus>',
    '<button onclick="alert(1)">evil-btn</button>',
    "<script>alert(localStorage.getItem('tydora-blog-token'))</script>",
    "$\\href{javascript:alert(1)}{math-xss}$",
  ];

  const { html } = renderTydoraMarkdown(vectors.join("\n\n"));

  assert.doesNotMatch(html, /<script\b/i, "must strip <script>");
  assert.doesNotMatch(html, /<iframe\b/i, "must strip <iframe>");
  assert.doesNotMatch(html, /<object\b|<embed\b|<meta\b/i, "must strip object/embed/meta");
  assert.doesNotMatch(html, /href\s*=\s*["'][^"']*javascript:/i, "must block javascript: href");
  assert.doesNotMatch(html, /href\s*=\s*["'][^"']*vbscript:/i, "must block vbscript: href");
  assert.doesNotMatch(html, /href\s*=\s*["'][^"']*data:text\/html/i, "must block data:text/html");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "must strip all event handlers");
  assert.doesNotMatch(html, /position\s*:\s*fixed/i, "must strip unsafe CSS positioning");
  assert.doesNotMatch(html, /url\s*\(/i, "must strip CSS url()");
  assert.doesNotMatch(html, /<button\b[^>]*>evil-btn<\/button>/i, "must neutralize raw <button>");
  assert.doesNotMatch(html, /<input\b[^>]*type="text"/i, "must neutralize raw text <input>");
});

test("preserves all Tydora inline templates, KaTeX math, callouts, tasks, and code copy buttons", () => {
  const md = [
    "## 第一节",
    "{{Hilite|yellow|{{Color|red|{{Ruby|漢字|かんじ}}}}}}",
    "{{Wavy|blue|2|波浪}} {{Straight|green|1|直线}} {{Double|purple|2|双线}} {{Font|Georgia|Serif}}",
    "==快捷高亮==",
    "行内公式 $E=mc^2$ 与根号 $\\sqrt{a^2+b^2}$",
    "$$\\frac{1}{2}$$",
    "> [!tip]- 折叠提示\n> 提示正文",
    "- [x] 已完成任务\n- [ ] 待办任务",
    "```js\nconst a = 1;\n```",
  ].join("\n\n");

  const out = renderTydoraMarkdown(md);
  assert.equal(out.hasMath, true);
  assert.equal(out.toc.length, 1);
  assert.match(out.html, /<mark class="md-hilite"[^>]*background-color:/);
  assert.match(out.html, /<span class="md-color"[^>]*color:#/);
  assert.match(out.html, /<ruby class="md-ruby">漢字<rp>\(<\/rp><rt>かんじ<\/rt><rp>\)<\/rp><\/ruby>/);
  assert.match(out.html, /data-style="wavy"/);
  assert.match(out.html, /data-style="straight"/);
  assert.match(out.html, /data-style="double"/);
  assert.match(out.html, /font-family:Georgia/);
  assert.match(out.html, /class="tydora-math-inline"/);
  assert.match(out.html, /class="tydora-math-block"/);
  assert.match(out.html, /<svg[^>]*><path/);
  assert.match(out.html, /<details class="callout callout-tip callout-foldable">/);
  assert.match(out.html, /<input type="checkbox" class="task-checkbox" disabled/);
  assert.match(out.html, /<button type="button" class="code-block-copy" data-copy-code/);
});
