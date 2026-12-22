import type { ReleaseBuild } from '../types';

const MANIFEST_FILE = 'meta.json';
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
  url: string;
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
  return Boolean(build?.publicUrl) && build?.status !== 'pending' && build?.status !== 'failed';
}

export async function getReleaseArtifactManifest(
  build: ReleaseBuild,
  signal?: AbortSignal,
): Promise<ReleaseArtifactManifest> {
  const baseUrl = normalizePublicBaseUrl(build.publicUrl);
  if (!baseUrl) {
    throw new ReleaseArtifactManifestError('该版本没有可读取的产物地址。', 'unavailable');
  }

  let response: Response;
  try {
    response = await fetch(new URL(MANIFEST_FILE, baseUrl), {
      cache: 'no-store',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ReleaseArtifactManifestError('无法连接该版本的产物清单。', 'unavailable');
  }
  if (!response.ok) {
    throw new ReleaseArtifactManifestError(
      response.status === 404
        ? '该版本未生成逐项产物清单。'
        : `产物清单读取失败：HTTP ${response.status}`,
      'unavailable',
    );
  }

  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_MANIFEST_BYTES) {
    throw new ReleaseArtifactManifestError('产物清单超过安全读取上限。', 'invalid');
  }

  const source = await readResponseTextWithLimit(response);

  let payload: unknown;
  try {
    payload = JSON.parse(source);
  } catch {
    throw new ReleaseArtifactManifestError('产物清单不是有效的 JSON。', 'invalid');
  }

  return parseReleaseArtifactManifest(payload, build, baseUrl);
}

export function parseReleaseArtifactManifest(
  payload: unknown,
  build: ReleaseBuild,
  baseUrl = normalizePublicBaseUrl(build.publicUrl),
): ReleaseArtifactManifest {
  if (!baseUrl || !isRecord(payload)) {
    throw new ReleaseArtifactManifestError('产物清单结构无效。', 'invalid');
  }

  const expectedProject = String(build.project || '').trim().toLowerCase();
  const project = typeof payload.project === 'string' ? payload.project.trim().toLowerCase() : '';
  const version = Number(payload.version);
  if (!expectedProject || project !== expectedProject || version !== build.version) {
    throw new ReleaseArtifactManifestError('产物清单与当前项目版本不匹配。', 'invalid');
  }

  if (!Array.isArray(payload.files) || payload.files.length > MAX_MANIFEST_FILES) {
    throw new ReleaseArtifactManifestError('产物清单中的文件列表无效。', 'invalid');
  }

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
      url: buildResourceUrl(baseUrl, path),
      kind: getReleaseArtifactFileKind(path),
    });
  }

  const buildInfo = isRecord(payload.buildInfo) ? payload.buildInfo : null;
  return {
    project,
    version,
    uploadedAt: normalizeTimestamp(payload.uploadedAt),
    outputDirectory: normalizeOutputDirectory(buildInfo?.artifactDir),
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

function normalizePublicBaseUrl(value: string | null | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
  } catch {
    return null;
  }
}

function normalizeResourcePath(value: string): string | null {
  const path = value.trim().replaceAll('\\', '/');
  if (
    !path ||
    path.length > MAX_RESOURCE_PATH_LENGTH ||
    path.startsWith('/') ||
    containsControlCharacter(path)
  ) {
    return null;
  }
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

function buildResourceUrl(baseUrl: URL, path: string) {
  const encodedPath = path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return new URL(encodedPath, baseUrl).toString();
}

async function readResponseTextWithLimit(response: Response) {
  if (!response.body) {
    const source = await response.text();
    if (new TextEncoder().encode(source).byteLength > MAX_MANIFEST_BYTES) {
      throw new ReleaseArtifactManifestError('产物清单超过安全读取上限。', 'invalid');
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
      throw new ReleaseArtifactManifestError('产物清单超过安全读取上限。', 'invalid');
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
