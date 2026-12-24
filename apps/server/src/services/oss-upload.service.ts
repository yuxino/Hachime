import { isPreviewId } from '../utils/project';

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

// Fresh per reservation, even when a deleted project's numeric versions restart.
// The client receives a logical final key for compatibility, never a PUT to it.
export function cloudUploadPrefix(previewId: unknown): string {
  if (!isPreviewId(previewId)) throw new UploadUrlValidationError('缺少有效的构建标识，无法签发云存储上传链接');
  return 'fe-upload/' + previewId + '/';
}
