import OSS from 'ali-oss';
import { getEnvironment } from '../config/env';
import { assertManagedReleasePrefix } from '../config/release';

export const MAX_PRESIGN_FILES_PER_REQUEST = 500;
export const DEFAULT_PRESIGN_EXPIRES_SECONDS = 900;

export type PresignFileInput = {
  path: string;
  contentType?: string;
  cacheControl?: string;
};

export type PresignedUploadItem = {
  path: string;
  objectKey: string;
  url: string;
  headers: Record<string, string>;
};

export type PresignedUploadBatch = {
  buildId: number;
  project: string;
  version: number;
  ossPrefix: string;
  expiresIn: number;
  urls: PresignedUploadItem[];
};

export class UploadUrlValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadUrlValidationError';
  }
}

export function normalizeUploadRelativePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') {
    throw new UploadUrlValidationError('上传文件路径必须是字符串');
  }

  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new UploadUrlValidationError('上传文件路径长度不合法');
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw new UploadUrlValidationError(`上传文件路径不合法: ${trimmed}`);
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new UploadUrlValidationError(`上传文件路径包含非法段: ${trimmed}`);
    }
  }

  return trimmed;
}

function normalizeHeaderValue(rawValue: unknown, fallback: string | null, label: string): string | null {
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return fallback;
  }
  if (typeof rawValue !== 'string') {
    throw new UploadUrlValidationError(`${label} 必须是字符串`);
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return fallback;
  }
  if (trimmed.length > 256 || /[\r\n\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new UploadUrlValidationError(`${label} 格式不合法`);
  }
  return trimmed;
}

function resolvePublicOssEndpoint(endpoint: string | null): string | undefined {
  if (!endpoint) {
    return undefined;
  }
  if (endpoint.toLowerCase().includes('-internal.aliyuncs.com')) {
    return endpoint.replace(/-internal\.aliyuncs\.com/i, '.aliyuncs.com');
  }
  return endpoint;
}

function createPresignClient() {
  const storage = getEnvironment().storage;
  return new OSS({
    region: storage.region,
    accessKeyId: storage.accessKeyId,
    accessKeySecret: storage.accessKeySecret,
    bucket: storage.bucket,
    endpoint: resolvePublicOssEndpoint(storage.endpoint),
    secure: true,
    timeout: 60000,
  });
}

export type SignatureUrlProvider = (
  objectKey: string,
  options: { method: 'PUT'; expires: number; 'Content-Type': string },
) => string;

export function createPresignedUploadUrlsWithSigner(
  input: {
    buildId: number;
    project: string;
    version: number;
    ossPrefix: string;
    files: unknown;
    expiresIn?: number;
  },
  signUrl: SignatureUrlProvider,
): PresignedUploadBatch {
  const normalizedPrefix = assertManagedReleasePrefix(input.project, input.version, input.ossPrefix);

  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new UploadUrlValidationError('files 必须是非空数组');
  }
  if (input.files.length > MAX_PRESIGN_FILES_PER_REQUEST) {
    throw new UploadUrlValidationError(`单次最多申请 ${MAX_PRESIGN_FILES_PER_REQUEST} 个文件上传链接`);
  }

  const expiresIn = input.expiresIn ?? DEFAULT_PRESIGN_EXPIRES_SECONDS;
  const seenPaths = new Set<string>();
  const urls: PresignedUploadItem[] = [];

  for (const rawFile of input.files) {
    if (!rawFile || typeof rawFile !== 'object') {
      throw new UploadUrlValidationError('files 中的每一项必须是对象');
    }

    const file = rawFile as Partial<PresignFileInput>;
    const relativePath = normalizeUploadRelativePath(file.path);
    if (seenPaths.has(relativePath)) {
      throw new UploadUrlValidationError(`上传文件列表包含重复路径: ${relativePath}`);
    }
    seenPaths.add(relativePath);

    const contentType = normalizeHeaderValue(
      file.contentType,
      'application/octet-stream',
      'contentType',
    ) as string;
    const cacheControl = normalizeHeaderValue(file.cacheControl, null, 'cacheControl');
    const objectKey = `${normalizedPrefix}${relativePath}`;
    const signedUrl = signUrl(objectKey, {
      method: 'PUT',
      expires: expiresIn,
      'Content-Type': contentType,
    });

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
    };

    urls.push({
      path: relativePath,
      objectKey,
      url: signedUrl,
      headers,
    });
  }

  return {
    buildId: input.buildId,
    project: input.project,
    version: input.version,
    ossPrefix: normalizedPrefix,
    expiresIn,
    urls,
  };
}

class OssUploadService {
  createPresignedUploadUrls(input: {
    buildId: number;
    project: string;
    version: number;
    ossPrefix: string;
    files: unknown;
    expiresIn?: number;
  }): PresignedUploadBatch {
    const client = createPresignClient();
    return createPresignedUploadUrlsWithSigner(input, (objectKey, options) =>
      client.signatureUrl(objectKey, options),
    );
  }
}

export const ossUploadService = new OssUploadService();
