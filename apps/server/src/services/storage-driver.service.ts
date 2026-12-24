import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import OSS from 'ali-oss';
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getEnvironment } from '../config/env';
import type { StorageDriverKind } from '../config/instance-config';
import { assertManagedReleasePrefix } from '../config/release';
import {
  DEFAULT_PRESIGN_EXPIRES_SECONDS,
  MAX_PRESIGN_FILES_PER_REQUEST,
  normalizeUploadRelativePath,
  UploadUrlValidationError,
  type PresignedUploadBatch,
  type PresignedUploadItem,
  type PresignFileInput,
} from './oss-upload.service';

function normalizeHeaderValue(
  rawValue: unknown,
  fallback: string | null,
  label: string,
): string | null {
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
  if (!endpoint) return undefined;
  if (endpoint.toLowerCase().includes('-internal.aliyuncs.com')) {
    return endpoint.replace(/-internal\.aliyuncs\.com/i, '.aliyuncs.com');
  }
  return endpoint;
}

function resolveS3Endpoint(driver: StorageDriverKind, region: string, endpoint: string | null): string | undefined {
  if (endpoint) return endpoint;
  if (driver === 'tencent-cos') {
    return `https://cos.${region}.myqcloud.com`;
  }
  return undefined;
}

function createS3Client(forPresign = false) {
  const storage = getEnvironment().storage;
  const endpoint = resolveS3Endpoint(storage.driver, storage.region, storage.endpoint);
  return new S3Client({
    region: storage.region || 'auto',
    endpoint,
    forcePathStyle: storage.driver === 's3',
    // The uploader supplies the body later. The SDK would otherwise sign CRC32 of zero bytes.
    requestChecksumCalculation: forPresign ? 'WHEN_REQUIRED' : undefined,
    credentials: {
      accessKeyId: storage.accessKeyId,
      secretAccessKey: storage.accessKeySecret,
    },
  });
}

function createAliOssClient(forPresign = false) {
  const storage = getEnvironment().storage;
  return new OSS({
    region: storage.region,
    accessKeyId: storage.accessKeyId,
    accessKeySecret: storage.accessKeySecret,
    bucket: storage.bucket,
    endpoint: forPresign ? resolvePublicOssEndpoint(storage.endpoint) : storage.endpoint || undefined,
    secure: forPresign ? true : undefined,
    timeout: forPresign ? 60000 : 300000,
  });
}

export function signLocalUploadToken(
  secret: string,
  buildId: number,
  relativePath: string,
  expiresAtUnix: number,
): string {
  return createHmac('sha256', secret)
    .update(`${buildId}:${relativePath}:${expiresAtUnix}`)
    .digest('base64url');
}

export function verifyLocalUploadToken(
  secret: string,
  buildId: number,
  relativePath: string,
  expiresAtUnix: number,
  signature: string,
): boolean {
  if (!Number.isSafeInteger(expiresAtUnix) || expiresAtUnix < Math.floor(Date.now() / 1000)) {
    return false;
  }
  if (!signature) return false;
  const expected = signLocalUploadToken(secret, buildId, relativePath, expiresAtUnix);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function resolveLocalObjectPath(localRootDir: string, objectKey: string): string {
  const root = path.resolve(localRootDir);
  const normalizedKey = objectKey.replace(/^\/+/, '');
  if (!normalizedKey || normalizedKey.includes('\\') || normalizedKey.includes('\u0000')) {
    throw new UploadUrlValidationError('本地存储路径不合法');
  }
  const target = path.resolve(root, normalizedKey);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new UploadUrlValidationError('本地存储路径越界');
  }
  return target;
}

class StorageDriverService {
  async createPresignedUploadUrls(input: {
    buildId: number;
    project: string;
    version: number;
    ossPrefix: string;
    files: unknown;
    requestOrigin?: string;
    expiresIn?: number;
  }): Promise<PresignedUploadBatch> {
    const normalizedPrefix = assertManagedReleasePrefix(input.project, input.version, input.ossPrefix);
    if (!Array.isArray(input.files) || input.files.length === 0) {
      throw new UploadUrlValidationError('files 必须是非空数组');
    }
    if (input.files.length > MAX_PRESIGN_FILES_PER_REQUEST) {
      throw new UploadUrlValidationError(`单次最多申请 ${MAX_PRESIGN_FILES_PER_REQUEST} 个文件上传链接`);
    }

    const env = getEnvironment();
    const driver = env.storage.driver;
    const expiresIn = input.expiresIn ?? DEFAULT_PRESIGN_EXPIRES_SECONDS;
    const expiresAtUnix = Math.floor(Date.now() / 1000) + expiresIn;

    const parsedFiles: Array<{
      relativePath: string;
      objectKey: string;
      contentType: string;
      cacheControl: string | null;
    }> = [];
    const seen = new Set<string>();

    for (const rawFile of input.files) {
      if (!rawFile || typeof rawFile !== 'object') {
        throw new UploadUrlValidationError('files 中的每一项必须是对象');
      }
      const file = rawFile as Partial<PresignFileInput>;
      const relativePath = normalizeUploadRelativePath(file.path);
      if (seen.has(relativePath)) {
        throw new UploadUrlValidationError(`上传文件列表包含重复路径: ${relativePath}`);
      }
      seen.add(relativePath);
      const contentType = normalizeHeaderValue(
        file.contentType,
        'application/octet-stream',
        'contentType',
      ) as string;
      const cacheControl = normalizeHeaderValue(file.cacheControl, null, 'cacheControl');
      parsedFiles.push({
        relativePath,
        objectKey: `${normalizedPrefix}${relativePath}`,
        contentType,
        cacheControl,
      });
    }

    const urls: PresignedUploadItem[] = [];

    if (driver === 'local') {
      const origin = (input.requestOrigin || env.adminOrigin).replace(/\/+$/, '');
      for (const item of parsedFiles) {
        const sig = signLocalUploadToken(
          env.releaseToken,
          input.buildId,
          item.relativePath,
          expiresAtUnix,
        );
        const query = new URLSearchParams({
          path: item.relativePath,
          expires: String(expiresAtUnix),
          sig,
        });
        urls.push({
          path: item.relativePath,
          objectKey: item.objectKey,
          url: `${origin}/api/v1/releases/builds/${input.buildId}/local-upload?${query.toString()}`,
          headers: {
            'Content-Type': item.contentType,
            ...(item.cacheControl ? { 'Cache-Control': item.cacheControl } : {}),
          },
        });
      }
    } else if (driver === 'aliyun-oss') {
      const client = createAliOssClient(true);
      for (const item of parsedFiles) {
        const signedUrl = client.signatureUrl(item.objectKey, {
          method: 'PUT',
          expires: expiresIn,
          'Content-Type': item.contentType,
        });
        urls.push({
          path: item.relativePath,
          objectKey: item.objectKey,
          url: signedUrl,
          headers: {
            'Content-Type': item.contentType,
            ...(item.cacheControl ? { 'Cache-Control': item.cacheControl } : {}),
          },
        });
      }
    } else {
      const s3 = createS3Client(true);
      for (const item of parsedFiles) {
        const command = new PutObjectCommand({
          Bucket: env.storage.bucket,
          Key: item.objectKey,
          ContentType: item.contentType,
          ...(item.cacheControl ? { CacheControl: item.cacheControl } : {}),
        });
        const signedUrl = await getSignedUrl(s3, command, { expiresIn });
        urls.push({
          path: item.relativePath,
          objectKey: item.objectKey,
          url: signedUrl,
          headers: {
            'Content-Type': item.contentType,
            ...(item.cacheControl ? { 'Cache-Control': item.cacheControl } : {}),
          },
        });
      }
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

  async writeLocalObject(objectKey: string, content: Buffer): Promise<void> {
    const localRootDir = getEnvironment().storage.localRootDir;
    const targetPath = resolveLocalObjectPath(localRootDir, objectKey);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, content);
  }

  async removeReleasePrefix(project: string, version: number, prefix: string): Promise<number> {
    const normalizedPrefix = assertManagedReleasePrefix(project, version, prefix);
    const env = getEnvironment();
    const driver = env.storage.driver;

    if (driver === 'local') {
      const targetDir = resolveLocalObjectPath(env.storage.localRootDir, normalizedPrefix);
      const count = await countLocalFiles(targetDir);
      await fs.rm(targetDir, { recursive: true, force: true });
      return count;
    }

    if (driver === 'aliyun-oss') {
      const client = createAliOssClient(false);
      const keys: string[] = [];
      let continuationToken: string | undefined;

      do {
        const result = await client.listV2(
          {
            prefix: normalizedPrefix,
            'continuation-token': continuationToken,
            'max-keys': '1000',
          },
          {},
        );
        for (const object of result.objects || []) {
          if (object.name) keys.push(object.name);
        }
        continuationToken =
          (result as typeof result & { nextContinuationToken?: string | null }).nextContinuationToken ||
          undefined;
      } while (continuationToken);

      for (let index = 0; index < keys.length; index += 1000) {
        const batch = keys.slice(index, index + 1000);
        if (batch.length > 0) {
          await client.deleteMulti(batch, { quiet: true });
        }
      }
      return keys.length;
    }

    const s3 = createS3Client();
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const listed = await s3.send(
        new ListObjectsV2Command({
          Bucket: env.storage.bucket,
          Prefix: normalizedPrefix,
          ContinuationToken: continuationToken,
          MaxKeys: 1000,
        }),
      );
      for (const item of listed.Contents || []) {
        if (item.Key) keys.push(item.Key);
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
    } while (continuationToken);

    for (let index = 0; index < keys.length; index += 1000) {
      const batch = keys.slice(index, index + 1000);
      if (batch.length > 0) {
        await s3.send(
          new DeleteObjectsCommand({
            Bucket: env.storage.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        );
      }
    }
    return keys.length;
  }
}

async function countLocalFiles(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return 0;
  let total = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      total += await countLocalFiles(path.join(dir, entry.name));
    } else {
      total += 1;
    }
  }
  return total;
}

export const storageDriverService = new StorageDriverService();
