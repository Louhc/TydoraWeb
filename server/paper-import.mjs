/**
 * 论文标识解析、元数据抓取与安全 PDF 流式下载（IACR ePrint / arXiv / DOI）。
 *
 * 安全边界：
 * - 严格按白名单正则解析标识，绝不接受任意 URL 发起服务端请求；
 * - 所有上游请求仅指向固定官方域名（eprint.iacr.org / export.arxiv.org / arxiv.org / api.crossref.org）；
 * - 手动处理重定向并逐跳校验协议与主机白名单，防止 SSRF 与重定向绕过。
 */
import { Readable } from "node:stream";

const ALLOWED_FETCH_HOSTS = new Set([
  "eprint.iacr.org",
  "export.arxiv.org",
  "arxiv.org",
  "api.crossref.org",
]);

const IACR_URL_RE = /^(?:https?:\/\/)?eprint\.iacr\.org\/(\d{4}\/\d{1,6})(?:\.pdf)?(?:[/?#].*)?$/i;
const IACR_PREFIX_RE = /^(?:iacr(?:\s+eprint)?|eprint)[\s:]+(\d{4}\/\d{1,6})$/i;
const IACR_ID_RE = /^(\d{4}\/\d{1,6})$/;

const ARXIV_URL_RE =
  /^(?:https?:\/\/)?(?:export\.)?arxiv\.org\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?(?:[/?#].*)?$/i;
const ARXIV_PREFIX_RE =
  /^arxiv[\s:]+((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?)$/i;
const ARXIV_ID_RE = /^((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?)$/i;

const DOI_URL_RE = /^(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\d{4,9}\/\S+)$/i;
const DOI_PREFIX_RE = /^doi[\s:]+(10\.\d{4,9}\/\S+)$/i;
const DOI_ID_RE = /^(10\.\d{4,9}\/\S+)$/i;

const USER_AGENT = "TydoraWeb/1.0 (+https://github.com/Louhc/TydoraWeb)";

export function parsePaperIdentifier(rawQuery) {
  const trimmed = String(rawQuery ?? "").trim();
  if (!trimmed || trimmed.length > 512) return null;

  for (const re of [IACR_URL_RE, IACR_PREFIX_RE, IACR_ID_RE]) {
    const m = trimmed.match(re);
    if (m) {
      return { source: "iacr", id: m[1], pdfAvailable: true };
    }
  }

  for (const re of [ARXIV_URL_RE, ARXIV_PREFIX_RE, ARXIV_ID_RE]) {
    const m = trimmed.match(re);
    if (m) {
      return { source: "arxiv", id: m[1], pdfAvailable: true };
    }
  }

  for (const re of [DOI_URL_RE, DOI_PREFIX_RE, DOI_ID_RE]) {
    const m = trimmed.match(re);
    if (m) {
      const doi = m[1].replace(/[.,;)\]]+$/, "");
      if (DOI_ID_RE.test(doi)) {
        return { source: "doi", id: doi, pdfAvailable: false };
      }
    }
  }

  return null;
}

export function decodeHtmlEntities(raw) {
  return String(raw ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function cleanWhitespace(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function parseYear(raw) {
  const m = String(raw ?? "").match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

function extractMetaValues(html, metaName) {
  const values = [];
  const tagRe = /<meta\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = tagRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    const nameMatch = tag.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const name = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? "").trim().toLowerCase();
    if (name !== metaName.toLowerCase()) continue;
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const val = cleanWhitespace(decodeHtmlEntities(contentMatch?.[1] ?? contentMatch?.[2] ?? ""));
    if (val) values.push(val);
  }
  return values;
}

export function parseIacrHtml(html, id) {
  const rawHtml = String(html ?? "");
  let title = extractMetaValues(rawHtml, "citation_title")[0] || "";
  if (!title) {
    const h3 = rawHtml.match(/<h3[^>]*class="[^"]*mb-3[^"]*"[^>]*>([\s\S]*?)<\/h3>/i) ||
      rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h3) {
      title = cleanWhitespace(decodeHtmlEntities(h3[1].replace(/<[^>]+>/g, " ")));
    }
  }
  const authors = extractMetaValues(rawHtml, "citation_author");
  const pubDate = extractMetaValues(rawHtml, "citation_publication_date")[0] || "";
  const year = parseYear(pubDate) ?? parseYear(id.slice(0, 4));
  const doi = extractMetaValues(rawHtml, "citation_doi")[0] || "";
  const pdfMeta = extractMetaValues(rawHtml, "citation_pdf_url")[0] || "";
  const pdfAvailable = Boolean(pdfMeta) || rawHtml.includes(`${id}.pdf`);

  return {
    source: "iacr",
    id,
    title,
    authors,
    year,
    venue: "IACR ePrint",
    doi,
    arxivId: "",
    eprintId: id,
    pdfAvailable,
  };
}

export function parseArxivAtom(xml, id) {
  const rawXml = String(xml ?? "");
  const entryMatch = rawXml.match(/<entry\b[^>]*>([\s\S]*?)<\/entry>/i);
  if (!entryMatch) return null;
  const entry = entryMatch[1];

  const titleMatch = entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanWhitespace(decodeHtmlEntities(titleMatch?.[1] ?? ""));
  if (!title || /^error$/i.test(title)) return null;

  const authors = [];
  const authorRe = /<author\b[^>]*>[\s\S]*?<name\b[^>]*>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
  let authorMatch;
  while ((authorMatch = authorRe.exec(entry)) !== null) {
    const name = cleanWhitespace(decodeHtmlEntities(authorMatch[1]));
    if (name) authors.push(name);
  }

  const publishedMatch = entry.match(/<published\b[^>]*>([\s\S]*?)<\/published>/i);
  const year = parseYear(publishedMatch?.[1] ?? "");

  const doiMatch = entry.match(/<arxiv:doi\b[^>]*>([\s\S]*?)<\/arxiv:doi>/i);
  const doi = cleanWhitespace(decodeHtmlEntities(doiMatch?.[1] ?? ""));

  const journalMatch = entry.match(/<arxiv:journal_ref\b[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i);
  const venue = cleanWhitespace(decodeHtmlEntities(journalMatch?.[1] ?? "")) || "arXiv";

  return {
    source: "arxiv",
    id,
    title,
    authors,
    year,
    venue,
    doi,
    arxivId: id,
    eprintId: "",
    pdfAvailable: true,
  };
}

export function parseCrossrefWork(payload, doi) {
  const msg = payload?.message;
  if (!msg || typeof msg !== "object") return null;

  const rawTitle = Array.isArray(msg.title) ? msg.title[0] : "";
  const title = cleanWhitespace(decodeHtmlEntities(String(rawTitle || "").replace(/<[^>]+>/g, " ")));
  if (!title) return null;

  const authors = Array.isArray(msg.author)
    ? msg.author
        .map((a) => {
          if (!a || typeof a !== "object") return "";
          if (a.name) return cleanWhitespace(String(a.name));
          return cleanWhitespace([a.given, a.family].filter(Boolean).join(" "));
        })
        .filter(Boolean)
    : [];

  const dateSources = [msg["published-print"], msg["published-online"], msg.issued, msg.created];
  let year = null;
  for (const ds of dateSources) {
    const y = ds?.["date-parts"]?.[0]?.[0];
    if (typeof y === "number" && Number.isInteger(y) && y >= 1000 && y <= 9999) {
      year = y;
      break;
    }
  }

  const venue = cleanWhitespace(
    (Array.isArray(msg["short-container-title"]) && msg["short-container-title"][0]) ||
      (Array.isArray(msg["container-title"]) && msg["container-title"][0]) ||
      msg.publisher ||
      "",
  );

  return {
    source: "doi",
    id: doi,
    title,
    authors,
    year,
    venue,
    doi,
    arxivId: "",
    eprintId: "",
    pdfAvailable: false,
  };
}

function assertAllowedUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    const err = new Error("只允许 HTTPS 官方论文来源");
    err.status = 400;
    err.code = "disallowed_protocol";
    throw err;
  }
  if (!ALLOWED_FETCH_HOSTS.has(parsed.hostname.toLowerCase())) {
    const err = new Error(`不支持的上游域名：${parsed.hostname}`);
    err.status = 400;
    err.code = "disallowed_host";
    throw err;
  }
  return parsed.toString();
}

async function fetchWithAllowedRedirects(initialUrl, { fetchImpl = fetch, timeoutMs = 15_000, accept = "*/*" } = {}) {
  let currentUrl = assertAllowedUrl(initialUrl);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "user-agent": USER_AGENT,
        accept,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === 3) {
        const err = new Error("上游重定向异常");
        err.status = 502;
        err.code = "upstream_redirect";
        throw err;
      }
      currentUrl = assertAllowedUrl(new URL(location, currentUrl).toString());
      continue;
    }
    return res;
  }
  const err = new Error("上游重定向过多");
  err.status = 502;
  err.code = "upstream_redirect";
  throw err;
}

export async function resolvePaperMetadata(rawQuery, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const parsed = parsePaperIdentifier(rawQuery);
  if (!parsed) {
    const err = new Error("无法识别论文编号，请输入 IACR 号（如 2024/1234）、arXiv 号（如 2401.12345）、DOI 或对应链接");
    err.status = 400;
    err.code = "invalid_paper_id";
    throw err;
  }

  let res;
  try {
    if (parsed.source === "iacr") {
      res = await fetchWithAllowedRedirects(`https://eprint.iacr.org/${parsed.id}`, {
        fetchImpl,
        timeoutMs,
        accept: "text/html,application/xhtml+xml",
      });
    } else if (parsed.source === "arxiv") {
      res = await fetchWithAllowedRedirects(
        `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parsed.id)}`,
        { fetchImpl, timeoutMs, accept: "application/atom+xml,application/xml,text/xml" },
      );
    } else {
      res = await fetchWithAllowedRedirects(
        `https://api.crossref.org/works/${encodeURIComponent(parsed.id)}`,
        { fetchImpl, timeoutMs, accept: "application/json" },
      );
    }
  } catch (cause) {
    if (cause?.status) throw cause;
    const isTimeout = cause?.name === "TimeoutError" || cause?.name === "AbortError";
    const err = new Error(isTimeout ? "获取论文元数据超时，请稍后重试" : "无法连接到论文数据源，请检查网络或稍后重试");
    err.status = isTimeout ? 504 : 502;
    err.code = isTimeout ? "upstream_timeout" : "upstream_network_error";
    throw err;
  }

  if (res.status === 404) {
    const err = new Error(`未找到该论文（${parsed.id}），请检查编号是否正确`);
    err.status = 404;
    err.code = "paper_not_found";
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`论文数据源返回异常（HTTP ${res.status}）`);
    err.status = 502;
    err.code = "upstream_http_error";
    throw err;
  }

  let paper = null;
  if (parsed.source === "iacr") {
    paper = parseIacrHtml(await res.text(), parsed.id);
    if (!paper.title) paper = null;
  } else if (parsed.source === "arxiv") {
    paper = parseArxivAtom(await res.text(), parsed.id);
  } else {
    paper = parseCrossrefWork(await res.json(), parsed.id);
  }

  if (!paper) {
    const err = new Error(`未找到该论文（${parsed.id}）的有效元数据`);
    err.status = 404;
    err.code = "paper_not_found";
    throw err;
  }
  return paper;
}

export async function downloadPaperPdfStream(
  source,
  rawId,
  { fetchImpl = fetch, timeoutMs = 45_000, maxBytes = 50 * 1024 * 1024 } = {},
) {
  const parsed = parsePaperIdentifier(rawId);
  if (!parsed || parsed.source !== source || (source !== "iacr" && source !== "arxiv")) {
    const err = new Error("仅支持从 IACR ePrint 或 arXiv 自动下载 PDF");
    err.status = 400;
    err.code = "unsupported_pdf_source";
    throw err;
  }

  const pdfUrl =
    source === "iacr"
      ? `https://eprint.iacr.org/${parsed.id}.pdf`
      : `https://arxiv.org/pdf/${parsed.id}.pdf`;

  let res;
  try {
    res = await fetchWithAllowedRedirects(pdfUrl, {
      fetchImpl,
      timeoutMs,
      accept: "application/pdf",
    });
  } catch (cause) {
    if (cause?.status) throw cause;
    const isTimeout = cause?.name === "TimeoutError" || cause?.name === "AbortError";
    const err = new Error(isTimeout ? "下载 PDF 超时，请稍后重试" : "下载 PDF 失败，请检查网络连接");
    err.status = isTimeout ? 504 : 502;
    err.code = isTimeout ? "pdf_download_timeout" : "pdf_download_failed";
    throw err;
  }

  if (res.status === 404) {
    const err = new Error(`未找到该论文的 PDF 文件（${parsed.id}）`);
    err.status = 404;
    err.code = "pdf_not_found";
    throw err;
  }
  const cfMitigated = (res.headers?.get?.("cf-mitigated") || "").toLowerCase();
  const serverHeader = (res.headers?.get?.("server") || "").toLowerCase();
  const contentType = (res.headers?.get?.("content-type") || "").toLowerCase();
  if (
    res.status === 403 &&
    (cfMitigated === "challenge" || (serverHeader.includes("cloudflare") && contentType.includes("text/html")))
  ) {
    const err = new Error(`来源站点启用了人机验证，无法自动下载，请手动打开 ${pdfUrl} 下载后上传`);
    err.status = 502;
    err.code = "pdf_cloudflare_challenge";
    err.pdfUrl = pdfUrl;
    throw err;
  }
  if (!res.ok || !res.body) {
    const err = new Error(`下载 PDF 失败（HTTP ${res.status}）`);
    err.status = 502;
    err.code = "pdf_download_failed";
    throw err;
  }

  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    const err = new Error(`PDF 不能超过 ${Math.floor(maxBytes / 1024 / 1024)} MB`);
    err.status = 413;
    err.code = "PDF_TOO_LARGE";
    throw err;
  }

  const safeName = `${source}-${parsed.id.replace(/[^a-z0-9._-]+/gi, "-")}.pdf`;
  const stream = typeof res.body.getReader === "function" ? Readable.fromWeb(res.body) : res.body;
  return { stream, filename: safeName };
}
