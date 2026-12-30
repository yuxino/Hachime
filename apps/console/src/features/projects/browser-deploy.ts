import type { ApiResponse, ReleaseBuild, ReleaseIdentity } from '../../types';
import { isPreviewId, isVersionTag, releaseLabel } from '../../utils/release-identity';

const API = import.meta.env.VITE_API_BASE_URL || '/api/v1';
const BATCH_SIZE = 100;
const CONCURRENCY = 4;

type Upload = { path: string; file: File };
type SignedFile = { path: string; url: string; headers: Record<string, string> };
type Batch = { buildId: number; urls: SignedFile[] };

export type UploadFolder = { name: string; indexFile: string; files: Upload[]; bytes: number; skipped: number };

export function prepareFolder(input: File[], indexFile = 'index.html', local = false): UploadFolder {
  const files: Upload[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  const name = input[0]?.webkitRelativePath?.split('/')[0] || '';
  for (const file of input) {
    const path = file.webkitRelativePath?.split('/').slice(1).join('/') || file.name;
    const parts = path.split('/');
    if (parts.some(part => part === 'node_modules' || (part.startsWith('.') && part !== '.well-known'))) continue;
    if (!path || path !== path.trim() || path.includes('\\') || path.length > 512 || parts.includes('') || seen.has(path)) {
      throw new Error('文件路径无效或重复，请检查 ' + path);
    }
    if (path === 'meta.json') throw new Error('Hachime 需要生成 meta.json，请先为根目录中的同名文件改名。');
    if (local && file.size > 50 * 1024 * 1024) throw new Error(path + ' 超过本地存储单文件 50 MB 的上传限制。');
    seen.add(path);
    bytes += file.size;
    files.push({ path, file });
  }
  if (!seen.has(indexFile)) throw new Error('缺少入口 ' + indexFile + '，请选择构建后的输出目录。');
  if (files.length > 50000) throw new Error('文件超过 50,000 个，请检查是否选中了源码目录。');
  return { name, indexFile, files, bytes, skipped: input.length - files.length };
}

function contentType(path: string, file: File) {
  if (/\.m?js$/i.test(path)) return 'application/javascript';
  if (/\.css$/i.test(path)) return 'text/css';
  if (/\.html?$/i.test(path)) return 'text/html; charset=utf-8';
  if (/\.wasm$/i.test(path)) return 'application/wasm';
  if (!file.type || /^(?:application|binary)\/octet-stream(?:\s*;|$)/i.test(file.type)) {
    if (/\.avif$/i.test(path)) return 'image/avif';
    if (/\.webm$/i.test(path)) return 'video/webm';
    if (/\.weba$/i.test(path)) return 'audio/webm';
  }
  return file.type || 'application/octet-stream';
}

class IncompleteResponse extends Error {}
class CredentialError extends Error {}
export class ArtifactMismatch extends Error {}

function lostResponse(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException || error instanceof IncompleteResponse;
}

async function releaseRequest<T>(path: string, token: string, body: object): Promise<T> {
  const res = await fetch(API + '/releases/builds/' + path, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const json = await res.json().catch(() => null) as ApiResponse<T> | null;
  if (res.status === 401 || res.status === 403) throw new CredentialError('请检查发布密钥和控制台访问权限。');
  if (path === 'reserve-preview' && res.status === 404) {
    throw new Error('网关不支持本次仅预览，未上传文件。请升级网关并核对 API 地址。');
  }
  if (res.status === 409 && json?.code === 409 && json.data && typeof json.data === 'object'
    && 'reason' in json.data && json.data.reason === 'artifact_mismatch') {
    throw new ArtifactMismatch('构建文件不完整，未切换线上版本。请检查入口文件和构建结果，重新选择目录上传。');
  }
  if (res.status >= 500 || (res.ok && !json)) throw new IncompleteResponse('服务未返回完整结果，请稍后重试。');
  if (!res.ok || json?.code !== 0) throw new Error(json?.message || '发布请求失败，HTTP ' + res.status);
  return json.data;
}

// Keep the original reservation binding across every confirmation attempt.
type ConfirmationIdentity = ReleaseIdentity & { project?: string };

export class UnconfirmedRelease extends Error {
  readonly project?: string;
  readonly buildId: number;
  readonly version: number;
  readonly previewId?: string | null;
  readonly versionLabel?: string | null;
  constructor(buildId: number, version: number, reason = '', identity: ConfirmationIdentity = {}) {
    super(reason + '暂时无法确认 ' + releaseLabel({ ...identity, version }) + ' 的结果。请重新确认，避免重复发布。');
    this.buildId = buildId;
    this.version = version;
    this.project = identity.project;
    this.previewId = identity.previewId;
    this.versionLabel = identity.versionLabel;
  }
}

export async function confirmRelease(id: number, version: number, token: string, fileCount: number, identity: ConfirmationIdentity = {}) {
  try {
    const result = await releaseRequest<ReleaseBuild>(id + '/finalize', token, {
      buildInfo: { fileCount, deploySource: 'console', manifestRequired: true },
    });
    if (result?.id === id && result.version === version &&
      (identity.project === undefined || result.project === identity.project) &&
      (!identity.previewId || identity.previewId === result.previewId) &&
      ((result.status === 'active' && result.isCurrent === true) ||
       (result.status === 'uploaded' && result.isCurrent === false))) return result;
  } catch (error) {
    if (error instanceof ArtifactMismatch) throw error;
    // Never start a new upload if finalize may already have committed.
    if (error instanceof CredentialError) throw new UnconfirmedRelease(id, version, error.message, identity);
  }
  throw new UnconfirmedRelease(id, version, '', identity);
}

// Keep only the idempotency key. A retry in the same dialog must not create
// a second pending version when the reservation response was lost.
const reservations = new WeakMap<UploadFolder, Map<string, string>>();

async function reserve(project: string, folder: UploadFolder, token: string, buildInfo: object, previewOnly: boolean) {
  const keys = reservations.get(folder) ?? new Map<string, string>();
  reservations.set(folder, keys);
  const endpoint = previewOnly ? 'reserve-preview' : 'reserve';
  const intent = endpoint + ':' + project;
  const requestKey = keys.get(intent) ?? 'console:' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  keys.set(intent, requestKey);
  const request = () => releaseRequest<ReleaseBuild>(endpoint, token, { project, requestKey, buildInfo });
  const build = await request().catch(error => {
    if (!lostResponse(error)) throw error;
    return request();
  });
  if (!build || build.project !== project || build.status !== 'pending' ||
    !Number.isSafeInteger(build.id) || build.id < 1 || !Number.isSafeInteger(build.version) || build.version < 1) {
    throw new Error('预留版本与当前项目不匹配，已停止上传。请刷新版本列表核对。');
  }
  if (previewOnly && (build.activationModeSnapshot !== 'stage' || !isPreviewId(build.previewId))) {
    throw new Error('网关未确认本次仅预览，已停止上传。请核对网关版本和项目记录。');
  }
  keys.delete(intent);
  return build;
}

export async function deployFolder(
  project: string, folder: UploadFolder, token: string, progress: (done: number, total: number) => void,
  tag = '', previewOnly = false,
) {
  if (tag && !isVersionTag(tag)) throw new Error('请检查版本标签。');
  // Keep the selection available for review, but guard direct calls before reservation.
  const entry = folder.files.find(item => item.path === folder.indexFile);
  if (entry?.file.size === 0) throw new Error(`${folder.indexFile} 是空文件，请重新构建并更换目录。`);
  const buildInfo = { deploySource: 'console', manifestRequired: true, artifactDir: folder.name || '.', fileCount: folder.files.length };
  // Keep labels and local folder names in the authenticated release record.
  const reserved = await reserve(project, folder, token, tag ? { ...buildInfo, tag } : buildInfo, previewOnly);
  const { id, version, previewId } = reserved;
  const identity = { project, previewId, versionLabel: reserved.versionLabel || tag };
  let done = 0;
  try {
    const meta = {
      project, ...(isPreviewId(previewId) ? { previewId } : { version }),
      buildInfo: { deploySource: 'console' }, uploadedAt: new Date().toISOString(), files: folder.files.map(f => f.path),
    };
    const manifest = new File([JSON.stringify(meta)], 'meta.json', { type: 'application/json' });
    const jobs = [...folder.files, { file: manifest, path: manifest.name }];
    progress(0, jobs.length);
    for (let start = 0; start < jobs.length; start += BATCH_SIZE) {
      const batch = jobs.slice(start, start + BATCH_SIZE);
      const signed = await releaseRequest<Batch>(id + '/upload-urls', token, {
        files: batch.map(({ path, file }) => ({
          path, contentType: contentType(path, file),
          cacheControl: /\.(html?|json)$/i.test(path) ? 'no-store' : 'public, max-age=31536000, immutable',
        })),
      });
      if (signed?.buildId !== id || !Array.isArray(signed.urls)) throw new Error('上传地址与当前版本不匹配。');
      const targets = new Map(signed.urls.map(item => [item.path, item]));
      if (targets.size !== batch.length || signed.urls.length !== batch.length || batch.some(item => !targets.has(item.path))) {
        throw new Error('上传地址与文件清单不匹配，已停止本批次上传。');
      }
      for (let offset = 0; offset < batch.length; offset += CONCURRENCY) {
        const results = await Promise.allSettled(batch.slice(offset, offset + CONCURRENCY).map(async ({ path, file }) => {
          const target = targets.get(path);
          if (!target) throw new Error('缺少上传地址，文件为 ' + path);
          // Only storage headers are sent on PUT. Never forward either API credential.
          const res = await fetch(target.url, {
            method: 'PUT', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
            headers: target.headers, body: file, signal: AbortSignal.timeout(120000),
          });
          if (!res.ok) throw new Error(path + ' 上传失败，HTTP ' + res.status);
          progress(++done, jobs.length);
        }));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
    }
  } catch (error) {
    const failed = await releaseRequest(id + '/fail', token, {
      failureReason: '浏览器上传未完成', buildInfo,
    }).then(() => true, () => false);
    if (!failed) throw new Error('上传中断，未能更新 ' + releaseLabel({ ...identity, version }) + ' 的状态。请检查版本时间线。');
    throw error;
  }
  return confirmRelease(id, version, token, folder.files.length, identity);
}
