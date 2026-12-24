import { getEnvironment } from './env';
import { isPreviewId } from '../utils/project';

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function stripProtocol(value: string): string {
  return value.replace(/^https?:\/\//, '');
}

export function getReleaseRootDomain(): string | null {
  const { adminOrigin, releaseRootDomain, setupRequired } = getEnvironment();
  if (releaseRootDomain) return releaseRootDomain;
  if (!adminOrigin || setupRequired) return null;
  const admin = new URL(adminOrigin);
  // Only loopback instances may derive an implicit wildcard. Keep project JS on
  // its own origin and forward requests through the normal project gateway.
  return admin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(admin.hostname)
    ? 'localhost'
    : null;
}

export function normalizeReleaseProject(project: string): string {
  const normalized = String(project || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(normalized)) {
    throw new Error('项目名只能包含小写字母、数字和中划线，且长度不能超过 63 个字符');
  }
  return normalized;
}

export function normalizeReleaseRequestKey(value: string): string {
  const normalized = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,199}$/.test(normalized)) {
    throw new Error('发布请求幂等键格式不合法');
  }
  return normalized;
}

function normalizeReleaseVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new Error('构建版本必须是正整数');
  }
  return version;
}

export function buildManagedOssPrefix(project: string, version: number): string {
  return `fe-build/${normalizeReleaseProject(project)}/${normalizeReleaseVersion(version)}/`;
}

export function assertManagedReleasePrefix(
  project: string,
  version: number,
  prefix: string,
): string {
  const expected = buildManagedOssPrefix(project, version);
  const normalized = String(prefix || '').trim().replace(/^\/+/, '').replace(/\/+$/, '/');
  if (normalized !== expected) {
    throw new Error(`OSS 前缀与项目版本不匹配，期望 ${expected}`);
  }
  return normalized;
}

function assertManagedPrefixShape(prefix: string): string {
  const normalized = String(prefix || '').trim().replace(/^\/+/, '').replace(/\/+$/, '/');
  if (!/^fe-build\/[a-z0-9][a-z0-9-]{0,62}\/[1-9]\d*\/$/.test(normalized)) {
    throw new Error('OSS 前缀不是受管理的发布前缀');
  }
  return normalized;
}

export function buildReleasePrefixPublicUrl(
  ossPrefix: string,
  publicBaseUrl?: string | null,
): string {
  const baseUrl = trimTrailingSlash(publicBaseUrl || getEnvironment().storage.publicBaseUrl);
  const normalizedPrefix = assertManagedPrefixShape(ossPrefix);

  return `${baseUrl}/${normalizedPrefix}`;
}

export function resolveReleasePublicUrl(
  release: { ossPrefix: string; publicUrl?: string | null },
  publicBaseUrl: string = getEnvironment().storage.publicBaseUrl,
): string {
  const storedUrl = release.publicUrl?.trim();
  if (storedUrl) {
    try {
      const candidate = new URL(storedUrl);
      const managedBase = new URL(publicBaseUrl);
      if (
        !['http:', 'https:'].includes(candidate.protocol) ||
        candidate.origin !== managedBase.origin ||
        candidate.username ||
        candidate.password ||
        candidate.search ||
        candidate.hash
      ) {
        throw new Error('legacy URL origin mismatch');
      }
      return `${trimTrailingSlash(candidate.toString())}/`;
    } catch {
      throw new Error('历史构建地址不在受管 CDN origin 下，需要先迁移后才能读取');
    }
  }

  return buildReleasePrefixPublicUrl(release.ossPrefix, publicBaseUrl);
}

type ManagedStorageConfig = {
  region: string;
  bucket: string;
  endpoint: string | null;
  publicBaseUrl: string;
};

export function deriveManagedReleaseStorage(
  project: string,
  version: number,
  storage: ManagedStorageConfig = getEnvironment().storage,
) {
  const ossPrefix = buildManagedOssPrefix(project, version);
  return {
    ossPrefix,
    ossBucket: storage.bucket,
    ossRegion: storage.region,
    ossEndpoint: storage.endpoint,
    publicUrl: buildReleasePrefixPublicUrl(ossPrefix, storage.publicBaseUrl),
  };
}

export function buildReleaseIndexUrl(ossPrefix: string, publicUrl?: string | null): string | null {
  const prefixPublicUrl = publicUrl || buildReleasePrefixPublicUrl(ossPrefix);
  if (!prefixPublicUrl) {
    return null;
  }

  return `${trimTrailingSlash(prefixPublicUrl)}/index.html`;
}

export function buildProjectDomain(project: string): string | null {
  const rootDomain = getReleaseRootDomain();
  if (!rootDomain) {
    return null;
  }

  return `${normalizeReleaseProject(project)}.${stripProtocol(rootDomain)}`;
}

export function buildVersionDomain(project: string, version: number, previewId: string | null): string | null {
  const rootDomain = getReleaseRootDomain();
  if (!rootDomain) {
    return null;
  }

  // Missing or malformed metadata must never turn a new build into a numeric preview.
  normalizeReleaseProject(project);
  normalizeReleaseVersion(version);
  if (!isPreviewId(previewId)) throw new Error('无效的预览标识，请检查版本数据与数据库迁移');
  return `pv-${previewId}.${stripProtocol(rootDomain)}`;
}

export function buildDomainUrl(domain: string | null): string | null {
  if (!domain) {
    return null;
  }

  if (domain.endsWith('.localhost') && getReleaseRootDomain() === 'localhost') {
    const origin = new URL(getEnvironment().adminOrigin);
    origin.hostname = domain;
    return origin.origin;
  }
  return `https://${domain}`;
}
