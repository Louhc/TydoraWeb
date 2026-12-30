import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import {
  downloadPaperPdfStream,
  parseArxivAtom,
  parseCrossrefWork,
  parseIacrHtml,
  parsePaperIdentifier,
  resolvePaperMetadata,
} from "../server/paper-import.mjs";

test("parsePaperIdentifier recognizes IACR, arXiv, and DOI forms and rejects arbitrary URLs", () => {
  assert.deepEqual(parsePaperIdentifier("2024/1234"), { source: "iacr", id: "2024/1234", pdfAvailable: true });
  assert.deepEqual(parsePaperIdentifier("IACR ePrint 2023/045"), { source: "iacr", id: "2023/045", pdfAvailable: true });
  assert.deepEqual(parsePaperIdentifier("https://eprint.iacr.org/2024/1234.pdf"), {
    source: "iacr",
    id: "2024/1234",
    pdfAvailable: true,
  });

  assert.deepEqual(parsePaperIdentifier("2401.12345v2"), { source: "arxiv", id: "2401.12345v2", pdfAvailable: true });
  assert.deepEqual(parsePaperIdentifier("arXiv:2401.12345"), { source: "arxiv", id: "2401.12345", pdfAvailable: true });
  assert.deepEqual(parsePaperIdentifier("https://arxiv.org/pdf/2401.12345.pdf"), {
    source: "arxiv",
    id: "2401.12345",
    pdfAvailable: true,
  });
  assert.deepEqual(parsePaperIdentifier("cs.CR/0601001"), { source: "arxiv", id: "cs.CR/0601001", pdfAvailable: true });

  assert.deepEqual(parsePaperIdentifier("10.1007/978-3-031-38554-4_1"), {
    source: "doi",
    id: "10.1007/978-3-031-38554-4_1",
    pdfAvailable: false,
  });
  assert.deepEqual(parsePaperIdentifier("https://doi.org/10.1145/123456.789012."), {
    source: "doi",
    id: "10.1145/123456.789012",
    pdfAvailable: false,
  });

  // Arbitrary / SSRF URLs must be rejected
  assert.equal(parsePaperIdentifier("http://127.0.0.1:3082/api/notes"), null);
  assert.equal(parsePaperIdentifier("https://evil.example.com/2024/1234.pdf"), null);
  assert.equal(parsePaperIdentifier(""), null);
});

test("parseIacrHtml extracts citation metadata and decodes HTML entities", () => {
  const html = `
    <html>
      <head>
        <meta name="citation_title" content="Lattice Signatures &amp; &#x201C;Fast&#x201D; Sampling">
        <meta name="citation_author" content="Alice Smith">
        <meta name="citation_author" content="Bob Jones">
        <meta name="citation_publication_date" content="2024/05/12">
        <meta name="citation_pdf_url" content="https://eprint.iacr.org/2024/1234.pdf">
      </head>
      <body><h3>Fallback</h3></body>
    </html>
  `;
  const parsed = parseIacrHtml(html, "2024/1234");
  assert.deepEqual(parsed, {
    source: "iacr",
    id: "2024/1234",
    title: "Lattice Signatures & \u201CFast\u201D Sampling",
    authors: ["Alice Smith", "Bob Jones"],
    year: 2024,
    venue: "IACR ePrint",
    doi: "",
    arxivId: "",
    eprintId: "2024/1234",
    pdfAvailable: true,
  });
});

test("parseArxivAtom extracts title, authors, year, doi, and journal_ref", () => {
  const xml = `
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
      <entry>
        <id>http://arxiv.org/abs/2401.12345v1</id>
        <published>2024-01-22T18:00:00Z</published>
        <title>  Post-Quantum\n  Key Exchange  </title>
        <author><name>Carol Lee</name></author>
        <author><name>Dan Wu</name></author>
        <arxiv:doi>10.1007/978-3-031-00000-0_1</arxiv:doi>
        <arxiv:journal_ref>EUROCRYPT 2024</arxiv:journal_ref>
      </entry>
    </feed>
  `;
  const parsed = parseArxivAtom(xml, "2401.12345");
  assert.deepEqual(parsed, {
    source: "arxiv",
    id: "2401.12345",
    title: "Post-Quantum Key Exchange",
    authors: ["Carol Lee", "Dan Wu"],
    year: 2024,
    venue: "EUROCRYPT 2024",
    doi: "10.1007/978-3-031-00000-0_1",
    arxivId: "2401.12345",
    eprintId: "",
    pdfAvailable: true,
  });
});

test("parseCrossrefWork extracts DOI metadata", () => {
  const payload = {
    message: {
      title: ["<i>Efficient</i> Zero-Knowledge Proofs"],
      author: [
        { given: "Eve", family: "Zhang" },
        { name: "Crypto Consortium" },
      ],
      "published-print": { "date-parts": [[2023, 8, 1]] },
      "short-container-title": ["CRYPTO 2023"],
    },
  };
  const parsed = parseCrossrefWork(payload, "10.1007/978-3-031-38554-4_1");
  assert.deepEqual(parsed, {
    source: "doi",
    id: "10.1007/978-3-031-38554-4_1",
    title: "Efficient Zero-Knowledge Proofs",
    authors: ["Eve Zhang", "Crypto Consortium"],
    year: 2023,
    venue: "CRYPTO 2023",
    doi: "10.1007/978-3-031-38554-4_1",
    arxivId: "",
    eprintId: "",
    pdfAvailable: false,
  });
});

test("resolvePaperMetadata and downloadPaperPdfStream enforce host allowlist on redirects", async () => {
  // 1. Disallowed redirect host must be blocked
  const evilRedirectFetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://evil.example.com/secret.pdf" },
    });

  await assert.rejects(
    () => resolvePaperMetadata("2024/1234", { fetchImpl: evilRedirectFetch }),
    (err) => err?.code === "disallowed_host" && err?.status === 400,
  );

  // 2. Valid IACR PDF stream download
  const pdfBytes = Buffer.from("%PDF-1.7\n%mock\n");
  const okPdfFetch = async (url) => {
    assert.equal(url, "https://eprint.iacr.org/2024/1234.pdf");
    return new Response(pdfBytes, {
      status: 200,
      headers: { "content-type": "application/pdf", "content-length": String(pdfBytes.length) },
    });
  };
  const downloaded = await downloadPaperPdfStream("iacr", "2024/1234", { fetchImpl: okPdfFetch });
  assert.equal(downloaded.filename, "iacr-2024-1234.pdf");
  const chunks = [];
  for await (const chunk of downloaded.stream) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString("utf8"), "%PDF-1.7\n%mock\n");

  // 3. Rejects PDF exceeding maxBytes
  await assert.rejects(
    () => downloadPaperPdfStream("iacr", "2024/1234", { fetchImpl: okPdfFetch, maxBytes: 4 }),
    (err) => err?.code === "PDF_TOO_LARGE" && err?.status === 413,
  );

  // 4. Rejects DOI for automatic PDF download
  await assert.rejects(
    () => downloadPaperPdfStream("doi", "10.1007/978-3-031-38554-4_1", { fetchImpl: okPdfFetch }),
    (err) => err?.code === "unsupported_pdf_source" && err?.status === 400,
  );

  // Keep Readable import used for Node stream compatibility check
  assert.equal(typeof Readable.fromWeb, "function");
});
