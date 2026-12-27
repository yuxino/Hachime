// Only fill missing or generic metadata. A .webm object can explicitly be
// audio/webm, just as an .avif file can have a more specific sequence type.
export function assetContentTypeFallback(path: string, contentType?: unknown) {
  const mime = String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    if (/\.avif$/i.test(path)) return 'image/avif';
    if (/\.webm$/i.test(path)) return 'video/webm';
    if (/\.weba$/i.test(path)) return 'audio/webm';
  }
}
