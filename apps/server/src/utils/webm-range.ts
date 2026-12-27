// Forward one byte range only. We don't have a matching validator for
// If-Range, so send the full representation for conditional requests.
export function singleByteRange(value?: string) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value?.trim() ?? '');
  if (!match || (!match[1] && !match[2])) return;
  const [, start, end] = match;
  if (start && end && Number(end) < Number(start)) return;
  return `bytes=${start}-${end}`;
}

// The input already passed singleByteRange. Clamp a long suffix to the
// entire file, and never read past the inclusive end of the requested span.
export function localByteRange(range: string, size: number) {
  const [first, last] = range.slice(6).split('-');
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if (start > end) return;
  return { start, end };
}

// Do not cache a partial body under the wrong offsets if an origin disagrees.
export function validPartialRange(requested: string | undefined, header: string, length?: string) {
  if (!requested) return false;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header);
  if (!match) return false;
  const [start, end, size] = match.slice(1).map(Number);
  if (!Number.isSafeInteger(size)) return false;
  const expected = localByteRange(requested, size);
  return expected?.start === start && expected.end === end &&
    (length === undefined || Number(length) === end - start + 1);
}
