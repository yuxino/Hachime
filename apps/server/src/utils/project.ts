const HOST_WITHOUT_PORT_PATTERN = /:\d+$/;

export function isPreviewId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
}

export function isReservedPreviewLabel(label: string): boolean {
  return (label.startsWith('pv-') && isPreviewId(label.slice(3))) || !!parseDebugLabel(label);
}

export function parseDebugLabel(label: string) {
  const match = /^pv-([0-9a-f]{24})-([0-9a-f]{24})$/.exec(label);
  return match ? { previewId: match[1], locator: match[2] } : null;
}

export function extractHostname(host?: string | null): string {
  return (host || '').trim().replace(HOST_WITHOUT_PORT_PATTERN, '').toLowerCase();
}

export function resolveProjectFromHost(host?: string | null, rootDomain?: string | null): { project: string; version?: number } | null {
  const hostname = extractHostname(host);

  if (!hostname) {
    return null;
  }

  let normalizedRootDomain = (rootDomain || '').trim().toLowerCase();
  
  // 如果没有配置根域名，自动从hostname提取根域名
  if (!normalizedRootDomain) {
    const parts = hostname.split('.');
    // 对于类似 hachime.example.cn 这种至少3段，取最后2段作为根域名
    if (parts.length >= 3) {
      normalizedRootDomain = parts.slice(-2).join('.');
    } else if (parts.length === 2) {
      // 直接是根域名的情况
      return null;
    } else {
      // 本地开发 localhost 或者 IP 地址的情况
      return null;
    }
  }

  if (hostname === normalizedRootDomain) {
    return null;
  }

  const suffix = `.${normalizedRootDomain}`;
  if (!hostname.endsWith(suffix)) {
    return null;
  }

  const subdomain = hostname.slice(0, -suffix.length).trim();
  if (!subdomain || subdomain.includes('.')) {
    return null;
  }

  // 解析版本号后缀，格式：项目名-v版本号 比如 mofu-v1、project-v2
  const versionMatch = subdomain.match(/^(.+)-v(\d+)$/);
  if (versionMatch) {
    return {
      project: versionMatch[1],
      version: parseInt(versionMatch[2], 10)
    };
  }

  // 没有版本号后缀，返回最新版本
  return {
    project: subdomain
  };
}
