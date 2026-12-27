import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import OSS from 'ali-oss';
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getEnvironment } from '../config/env';
import type { StorageDriverKind } from '../config/instance-config';
import { assertManagedReleasePrefix } from '../config/release';
import { assetContentTypeFallback } from '../utils/asset-content-type';
import {
  cloudUploadPrefix,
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

// Verify the complete page chain and scope before considering an upload
// complete or deleting any keys. Some gateways return HTTP 200 on partial results.
async function visitRemoteObjects(
  oss: OSS | null, s3: S3Client | null, bucket: string, prefix: string, deadline: AbortSignal,
  visit: (key: string, size: number, etag?: string) => void,
) {
  const add = (key: string, size: number, etag?: string) => {
    if (!key.startsWith(prefix)) throw new Error('Object outside release prefix');
    visit(key, size, etag);
  };
  let token: string | undefined;
  const seen = new Set<string>();
  for (;;) {
    deadline.throwIfAborted();
    if (oss) {
      const result = await oss.listV2({ prefix, 'continuation-token': token, 'max-keys': '1000' }, { timeout: 8000 });
      for (const item of result.objects || []) add(item.name, item.size, item.etag);
      if (!result.isTruncated) break;
      token = (result as typeof result & { nextContinuationToken?: string }).nextContinuationToken;
    } else {
      const result = await s3!.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000,
      }), { abortSignal: deadline });
      for (const item of result.Contents || []) add(item.Key || '', item.Size ?? -1, item.ETag);
      if (!result.IsTruncated) break;
      token = result.NextContinuationToken;
    }
    if (!token || seen.has(token)) throw new Error('Incomplete storage inventory');
    seen.add(token);
  }
}

export class InvalidInventoryError extends Error {}

class StorageDriverService {
  async createPresignedUploadUrls(input: {
    buildId: number;
    previewId: string | null;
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
        contentType: assetContentTypeFallback(relativePath, contentType) ?? contentType,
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
      const target = cloudUploadPrefix(input.previewId);
      const client = createAliOssClient(true);
      for (const item of parsedFiles) {
        const signedUrl = client.signatureUrl(target + item.relativePath, {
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
      const target = cloudUploadPrefix(input.previewId);
      const s3 = createS3Client(true);
      for (const item of parsedFiles) {
        const command = new PutObjectCommand({
          Bucket: env.storage.bucket,
          Key: target + item.relativePath,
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
    // A failed write must not expose a truncated object to a later retry.
    // Keep temporary files outside all release prefixes on the same volume.
    const temp = await fs.mkdtemp(path.join(localRootDir, '.upload-'));
    try {
      const part = path.join(temp, 'part');
      await fs.writeFile(part, content, { flag: 'wx' });
      await fs.rename(part, targetPath);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }

  // Inspect the origin directly. Public URLs can be cached, gated, or
  // unreachable from the server. Never trust a browser's upload counter.
  async inspectRelease(prefix: string, indexFile: string, maxFiles: number, maxMetaBytes: number) {
    const { storage } = getEnvironment();
    const files = new Set<string>();
    const etags = new Map<string, string>();
    let entryBytes = 0;
    let metaBytes = 0;
    const add = (key: string, size: number, etag?: string) => {
      const name = key.slice(prefix.length);
      if (name.endsWith('/') && size === 0) return;
      if (normalizeUploadRelativePath(name) !== name || files.has(name) || !Number.isSafeInteger(size) || size < 0) {
        throw new Error('Invalid storage inventory');
      }
      if (name === indexFile) entryBytes = size;
      if (name === 'meta.json') metaBytes = size;
      files.add(name);
      if (etag) etags.set(name, etag);
      if (files.size > maxFiles + 1 || metaBytes > maxMetaBytes) throw new InvalidInventoryError('Release exceeds limits');
    };
    const deadline = AbortSignal.timeout(12_000);
    let readMeta: () => Promise<AsyncIterable<Uint8Array>>;
    if (storage.driver === 'local') {
      const dir = resolveLocalObjectPath(storage.localRootDir, prefix);
      const walk = async (parent: string) => {
        deadline.throwIfAborted();
        const entries = await fs.readdir(path.join(dir, parent), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
          if (!parent && error.code === 'ENOENT') return [];
          throw error;
        });
        for (const item of entries) {
          const name = parent + item.name;
          if (item.isDirectory()) await walk(name + '/');
          else if (item.isFile()) {
            // Only the entry and optional manifest need a second syscall.
            const size = name === indexFile || name === 'meta.json' ? (await fs.stat(path.join(dir, name))).size : 0;
            add(prefix + name, size);
          } else throw new Error('Expected a regular file');
        }
      };
      await walk('');
      readMeta = async () => (await fs.open(path.join(dir, 'meta.json'), 'r')).createReadStream({ signal: deadline });
    } else {
      const oss = storage.driver === 'aliyun-oss' ? createAliOssClient() : null;
      const s3 = oss ? null : createS3Client();
      await visitRemoteObjects(oss, s3, storage.bucket, prefix, deadline, add);
      readMeta = async () => {
        const key = prefix + 'meta.json';
        if (oss) return (await oss.getStream(key, { timeout: 8000 })).stream;
        const result = await s3!.send(new GetObjectCommand({ Bucket: storage.bucket, Key: key }), { abortSignal: deadline });
        if (!result.Body) throw new Error('Empty metadata');
        return result.Body as AsyncIterable<Uint8Array>;
      };
    }
    let manifest: string | null = null;
    if (files.delete('meta.json')) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      for await (const chunk of await readMeta()) {
        total += chunk.length;
        if (total > maxMetaBytes) throw new InvalidInventoryError('Manifest too large');
        chunks.push(chunk);
      }
      if (total !== metaBytes) throw new Error('Incomplete manifest');
      try {
        manifest = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
      } catch {
        throw new InvalidInventoryError('Invalid manifest encoding');
      }
    }
    return { files, entryBytes, manifest, etags };
  }

  // The caller holds the project lock for a still-pending build. Each
  // source must match the object listed before validation. Drain every
  // in-flight copy before cleanup or returning control to another retry.
  async copyStagedRelease(
    project: string, version: number, prefix: string, previewId: string | null, etags: Map<string, string>,
  ): Promise<Map<string, string>> {
    const source = cloudUploadPrefix(previewId);
    const target = assertManagedReleasePrefix(project, version, prefix);
    const { storage } = getEnvironment();
    if (storage.driver === 'local') throw new Error('Expected object storage');
    const oss = storage.driver === 'aliyun-oss' ? createAliOssClient() : null;
    const s3 = oss ? null : createS3Client();
    const copied = new Map<string, string>();
    const entries = etags.entries();
    let failed = false;
    const worker = async () => {
      for (const [name, etag] of entries) {
        if (failed) return;
        try {
          if (normalizeUploadRelativePath(name) !== name || !etag || etag === '*') throw new Error('Invalid source');
          let destinationEtag: string | undefined;
          if (oss) {
            const response = await oss.copy(target + name, source + name, {
              timeout: 12000, headers: { 'If-Match': etag },
            });
            destinationEtag = response.data?.etag;
          } else {
            const key = (source + name).split('/').map(encodeURIComponent).join('/');
            const result = await s3!.send(new CopyObjectCommand({
              Bucket: storage.bucket, Key: target + name, CopySource: storage.bucket + '/' + key,
              CopySourceIfMatch: etag,
            }), { abortSignal: AbortSignal.timeout(12000) });
            destinationEtag = result.CopyObjectResult?.ETag;
          }
          if (!destinationEtag) throw new Error('Missing copy confirmation');
          copied.set(name, destinationEtag);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    const results = await Promise.allSettled(Array.from({ length: Math.min(6, etags.size) }, worker));
    const error = results.find(result => result.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
    return copied;
  }

  async removeStagedRelease(previewId: string | null): Promise<number> {
    if (getEnvironment().storage.driver === 'local') throw new Error('Expected object storage');
    return this.removeObjects(cloudUploadPrefix(previewId));
  }

  async removeReleasePrefix(project: string, version: number, prefix: string): Promise<number> {
    return this.removeObjects(assertManagedReleasePrefix(project, version, prefix));
  }

  private async removeObjects(normalizedPrefix: string): Promise<number> {
    const env = getEnvironment();
    const driver = env.storage.driver;

    if (driver === 'local') {
      const targetDir = resolveLocalObjectPath(env.storage.localRootDir, normalizedPrefix);
      const count = await countLocalFiles(targetDir);
      await fs.rm(targetDir, { recursive: true, force: true });
      return count;
    }

    const oss = driver === 'aliyun-oss' ? createAliOssClient() : null;
    const s3 = oss ? null : createS3Client();
    const keys: string[] = [];
    await visitRemoteObjects(oss, s3, env.storage.bucket, normalizedPrefix, AbortSignal.timeout(60_000),
      key => keys.push(key));
    for (let index = 0; index < keys.length; index += 1000) {
      const batch = keys.slice(index, index + 1000);
      if (oss) {
        const result = await oss.deleteMulti(batch, { quiet: false });
        if (result.deleted?.length !== batch.length) throw new Error('Object removal incomplete');
      } else {
        const result = await s3!.send(new DeleteObjectsCommand({
          Bucket: env.storage.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: false },
        }));
        if (result.Errors?.length || result.Deleted?.length !== batch.length) throw new Error('Object removal incomplete');
      }
    }
    return keys.length;
  }
}

async function countLocalFiles(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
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
