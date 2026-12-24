export type VersionInfo = {
  tag?: unknown;
  gitTag?: unknown;
  releaseTag?: unknown;
  gitCommit?: unknown;
  commit?: unknown;
  sha?: unknown;
  createdAt?: string;
};

type VersionSummary = {
  previewId?: string | null;
  versionLabel?: string | null;
  version: number | string;
  buildInfo?: VersionInfo | null;
  createdAt?: string;
};

export function isPreviewId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/.test(value);
}

// CI metadata and server responses are untrusted terminal input.
export function safeTag(tag: unknown): tag is string {
  return typeof tag === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._+/-]{0,47}$/u.test(tag);
}

export function releaseTime(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 19).replace('T', ' ');
}

export function describeBuild(build: VersionSummary, localInfo?: VersionInfo, withTime = true) {
  const info = build.buildInfo ?? localInfo;
  const tag = [info?.tag, info?.gitTag, info?.releaseTag].find(safeTag);
  const sha = [info?.gitCommit, info?.commit, info?.sha]
    .find((value): value is string => typeof value === 'string' && /^[a-f\d]{7,64}$/i.test(value));
  const short = isPreviewId(build.previewId) ? build.previewId.slice(0, 10) : null;
  const server = safeTag(build.versionLabel) && build.versionLabel !== short ? build.versionLabel : null;
  const time = withTime && releaseTime(build.createdAt ?? info?.createdAt);
  const label = tag || server || sha?.slice(0, 8).toLowerCase() || (time ? time + ' UTC' : null);
  if (short) return (label && label !== short ? label + ' · ' : '') + 'pv-' + short;
  // Old gateways have no external identifier. Keep their explicit rollback selector usable.
  return (label ? label + ' · ' : '') + 'v' + build.version;
}

export function publicOrigin(raw: string | null | undefined, previewId?: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (previewId && (!isPreviewId(previewId) || url.hostname.split('.')[0] !== 'pv-' + previewId)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export const previewHint = 'pv- 预览地址需要授权。请在控制台打开私密预览或按需生成分享链接。';
