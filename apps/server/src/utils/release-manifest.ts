import { normalizeUploadRelativePath } from '../services/oss-upload.service';

export const maxManifestFiles = 50_000;
export const manifestByteLimit = 5 * 1024 * 1024;
type Target = { project: string; previewId: string | null; version: number };

// The uploaded manifest belongs to a project, not to the control plane.
// Never proxy arbitrary storage URLs or echo its private build information.
export function readManifest(text: string, build: Target) {
  const data = JSON.parse(text);
  if (
    data?.project !== build.project ||
    (data.previewId === undefined && data.version === undefined) ||
    (data.previewId !== undefined && data.previewId !== build.previewId) ||
    (data.version !== undefined && data.version !== build.version) ||
    !Array.isArray(data.files) ||
    data.files.length > maxManifestFiles
  )
    throw new Error('Invalid manifest');
  const files = new Set<string>();
  for (const file of data.files) {
    if (
      normalizeUploadRelativePath(file) !== file ||
      files.has(file) ||
      /^[a-z][a-z0-9+.-]*:/i.test(file) ||
      /[?#]/.test(file)
    )
      throw new Error('Invalid file path');
    files.add(file);
  }
  const when = typeof data.uploadedAt === 'string' ? Date.parse(data.uploadedAt) : NaN;
  return {
    project: build.project,
    ...(data.previewId ? { previewId: build.previewId } : { version: build.version }),
    files: [...files],
    uploadedAt: Number.isFinite(when) ? new Date(when).toISOString() : null,
  };
}
