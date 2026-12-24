import type { ReleaseBuild } from '../types';
import { ApiError, request } from './api';
import { projectPageUrl } from './project-preview';
import { isPreviewId, releaseRoute } from './release-identity';

const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;
const MAX_MANIFEST_FILES = 50_000;
const MAX_RESOURCE_PATH_LENGTH = 1_024;

export type ReleaseArtifactFileKind =
  | 'html'
  | 'javascript'
  | 'stylesheet'
  | 'image'
  | 'font'
  | 'data'
  | 'worker'
  | 'other';

export type ReleaseArtifactFile = {
  path: string;
  url?: string;
  kind: ReleaseArtifactFileKind;
};

export type ReleaseArtifactManifest = {
  project: string;
  version: number;
  uploadedAt: string | null;
  outputDirectory: string | null;
  files: ReleaseArtifactFile[];
};

export class ReleaseArtifactManifestError extends Error {
  readonly kind: 'unavailable' | 'invalid';

  constructor(message: string, kind: 'unavailable' | 'invalid') {
    super(message);
    this.name = 'ReleaseArtifactManifestError';
    this.kind = kind;
  }
}

export function canReadReleaseArtifactManifest(build: ReleaseBuild | null | undefined) {
  return !!build && (build.status === 'uploaded' || build.status === 'active') &&
    !!build.project && /^[a-z0-9][a-z0-9-]{0,62}$/.test(build.project) &&
    Number.isSafeInteger(build.version) && build.version > 0;
}

export async function getReleaseArtifactManifest(
  build: ReleaseBuild,
  signal?: AbortSignal,
): Promise<ReleaseArtifactManifest> {
  if (!build.project || !canReadReleaseArtifactManifest(build)) {
    throw new ReleaseArtifactManifestError('该版本没有可读取的产物地址。', 'unavailable');
  }

  // Raw storage may intentionally return 404 for a protected or staged version.
  // Only an administrator can read the sanitized file list, never via a CDN.
  const path = `/releases/projects/${encodeURIComponent(build.project)}/builds/version/${releaseRoute(build)}/manifest`;
  let payload: unknown;
  try {
    payload = await request(path, { signal, mode: 'same-origin', redirect: 'error' }, { readJson: readManifestJson });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 413) throw new ReleaseArtifactManifestError('产物清单超过安全读取上限。', 'invalid');
    if (error.status === 422) throw new ReleaseArtifactManifestError('产物清单结构无效。', 'invalid');
    if (error.status === 404) throw new ReleaseArtifactManifestError('未找到该版本的产物清单。', 'unavailable');
    if (!error.status || error.status >= 500) throw new ReleaseArtifactManifestError('无法连接该版本的产物清单。', 'unavailable');
    throw new ReleaseArtifactManifestError(error.message, 'unavailable');
  }
  return parseReleaseArtifactManifest(payload, build);
}

export function parseReleaseArtifactManifest(
  payload: unknown,
  build: ReleaseBuild,
): ReleaseArtifactManifest {
  if (!isRecord(payload)) {
    throw new ReleaseArtifactManifestError('产物清单结构无效。', 'invalid');
  }

  const { project, previewId, version } = payload;
  if (
    typeof project !== 'string' || !project || project !== build.project ||
    (previewId === undefined && version === undefined) ||
    (previewId !== undefined && (!isPreviewId(previewId) || previewId !== build.previewId)) ||
    (version !== undefined && version !== build.version)
  ) {
    throw new ReleaseArtifactManifestError('产物清单与当前项目版本不匹配。', 'invalid');
  }

  if (!Array.isArray(payload.files) || payload.files.length > MAX_MANIFEST_FILES) {
    throw new ReleaseArtifactManifestError('产物清单中的文件列表无效。', 'invalid');
  }

  const baseUrl = legacyPreviewBase(build);
  const seen = new Set<string>();
  const files: ReleaseArtifactFile[] = [];
  for (const value of payload.files) {
    if (typeof value !== 'string') {
      throw new ReleaseArtifactManifestError('产物清单包含无效文件项。', 'invalid');
    }
    const path = normalizeResourcePath(value);
    if (!path) {
      throw new ReleaseArtifactManifestError('产物清单包含不安全的文件路径。', 'invalid');
    }
    if (seen.has(path)) continue;
    seen.add(path);
    files.push({
      path,
      ...(baseUrl ? { url: buildResourceUrl(baseUrl, path) } : {}),
      kind: getReleaseArtifactFileKind(path),
    });
  }

  return {
    project,
    version: build.version,
    uploadedAt: normalizeTimestamp(payload.uploadedAt),
    outputDirectory: normalizeOutputDirectory(build.buildInfo?.artifactDir),
    files,
  };
}

export function getReleaseArtifactFileKind(path: string): ReleaseArtifactFileKind {
  const normalized = path.toLowerCase();
  if (/\.html?$/.test(normalized)) return 'html';
  if (/\.(m?js|cjs|jsx|ts|tsx)$/.test(normalized)) return normalized.includes('worker') ? 'worker' : 'javascript';
  if (/\.css$/.test(normalized)) return 'stylesheet';
  if (/\.(png|jpe?g|gif|svg|webp|avif|ico)$/.test(normalized)) return 'image';
  if (/\.(woff2?|ttf|otf|eot)$/.test(normalized)) return 'font';
  if (/\.(json|xml|txt|map|webmanifest)$/.test(normalized)) return 'data';
  if (normalized.includes('worker')) return 'worker';
  return 'other';
}

// Ticket-protected previews can only be opened by the explicit preview action.
function legacyPreviewBase(build: ReleaseBuild) {
  const url = projectPageUrl(build.versionUrl);
  if (build.previewId || !url || url.pathname !== '/' || url.search || url.hash ||
    !url.hostname.startsWith(`${build.project}-v${build.version}.`)) return null;
  return url;
}

function normalizeResourcePath(path: string): string | null {
  if (
    !path ||
    path.trim() !== path ||
    path.includes('\\') ||
    /^[a-z][a-z0-9+.-]*:/i.test(path) ||
    /[?#]/.test(path) ||
    path.length > MAX_RESOURCE_PATH_LENGTH ||
    path.startsWith('/') ||
    containsControlCharacter(path)
  ) {
    return null;
  }
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return path;
}

function buildResourceUrl(baseUrl: URL, path: string) {
  const encodedPath = path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return new URL(encodedPath, baseUrl).toString();
}

async function readManifestJson(response: Response) {
  const contentLength = Number(response.headers.get('content-length'));
  if (contentLength > MAX_MANIFEST_BYTES) {
    await response.body?.cancel();
    throw new ApiError('产物清单超过安全读取上限。', 413);
  }
  const source = await readResponseTextWithLimit(response);
  try {
    return JSON.parse(source);
  } catch {
    throw new ApiError('产物清单不是有效的 JSON。', 422);
  }
}

async function readResponseTextWithLimit(response: Response) {
  if (!response.body) {
    const source = await response.text();
    if (new TextEncoder().encode(source).byteLength > MAX_MANIFEST_BYTES) {
      throw new ApiError('产物清单超过安全读取上限。', 413);
    }
    return source;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let source = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_MANIFEST_BYTES) {
      await reader.cancel();
      throw new ApiError('产物清单超过安全读取上限。', 413);
    }
    source += decoder.decode(value, { stream: true });
  }
  return source + decoder.decode();
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeOutputDirectory(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 200 || containsControlCharacter(normalized)) return null;
  return normalized;
}

function containsControlCharacter(value: string) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
