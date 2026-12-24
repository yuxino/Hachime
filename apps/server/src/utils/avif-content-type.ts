// Old clients and some object stores omit AVIF metadata. Leave specific
// types (including image/avif-sequence) and all other file types intact.
export function avifContentTypeFallback(path: string, contentType?: unknown) {
  if (!/\.avif$/i.test(path)) return;
  const mime = String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    return 'image/avif';
  }
}
