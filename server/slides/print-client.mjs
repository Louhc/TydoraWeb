import http from "node:http";

const busy = new Set();
export async function remotePdf(socketPath, job, { signal, instance, buildId, timings, endpoint = "/print" }) {
  if (busy.has(instance)) throw Object.assign(Error("PRINT_UNAVAILABLE"), { status: 503 });
  busy.add(instance);
  const deadline = AbortSignal.timeout(35_000);
  try {
    const body = JSON.stringify(job);
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        socketPath, method: "POST", path: endpoint, agent: false,
        signal: AbortSignal.any([signal, deadline]),
        headers: { "x-build": buildId, "content-length": Buffer.byteLength(body) },
      }, resolve);
      request.on("error", reject);
      request.end(body);
    });
    const chunks = [];
    for await (const part of response) chunks.push(part);
    const bytes = Buffer.concat(chunks);
    if (response.statusCode !== 200) {
      const { code, page } = JSON.parse(bytes.toString());
      throw Object.assign(Error(code), { status: response.statusCode, code, page });
    }
    if (!bytes.toString("ascii", 0, 5).startsWith("%PDF-") || !bytes.subarray(-1024).includes("%%EOF"))
      throw Error("Invalid print response");
    Object.assign(timings, JSON.parse(response.headers["x-print-times"]));
    return bytes;
  } catch (error) {
    if (deadline.aborted) throw Object.assign(Error("PRINT_TIMEOUT"), { status: 504 });
    throw error;
  } finally { busy.delete(instance); }
}
