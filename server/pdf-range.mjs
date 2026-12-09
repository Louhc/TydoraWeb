export function parsePdfRange(rawHeader, fileSize) {
  if (rawHeader === undefined || rawHeader === null || rawHeader === "") {
    return { kind: "none" };
  }
  const fail = (kind = "invalid") => ({ kind });
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return fail();
  const match = String(rawHeader).trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return fail();
  if (fileSize === 0) return fail("unsatisfiable");

  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return fail("unsatisfiable");
    const length = Math.min(suffixLength, fileSize);
    return { kind: "range", start: fileSize - length, end: fileSize - 1 };
  }

  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : fileSize - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return fail();
  if (start >= fileSize) return fail("unsatisfiable");
  if (start > end) return fail();
  return { kind: "range", start, end: Math.min(end, fileSize - 1) };
}
