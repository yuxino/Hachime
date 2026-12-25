import {
  DEFAULT_PROJECT_ANALYTICS_CONFIG,
  normalizeProjectAnalyticsConfig,
  type ProjectAnalyticsConfig,
} from '../analytics/telemetry';

export type ProjectRoutingMode = 'history' | 'hash' | 'static';
export type ProjectAccessPolicy = 'public' | 'passcode' | 'offline';
export const PROJECT_ACCESS_POLICIES: readonly ProjectAccessPolicy[] = ['public', 'passcode', 'offline'];

export function isProjectAccessPolicy(value: unknown): value is ProjectAccessPolicy {
  return typeof value === 'string' && PROJECT_ACCESS_POLICIES.includes(value as ProjectAccessPolicy);
}

export type ProjectRuntimeSettings = {
  routingMode: ProjectRoutingMode;
  indexFile: string;
  assetPrefixes: string[];
  accessPolicy: ProjectAccessPolicy;
  displayName: string | null;
  description: string | null;
  analyticsConfig?: ProjectAnalyticsConfig;
};

const DEFAULT_PROJECT_RUNTIME_SETTINGS: ProjectRuntimeSettings = {
  routingMode: 'history',
  indexFile: 'index.html',
  assetPrefixes: ['assets', 'static', 'favicon', 'manifest', 'sw.js', 'workbox-'],
  accessPolicy: 'public',
  displayName: null,
  description: null,
};

function normalizeOptionalText(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized || null;
}

export function normalizeProjectRuntimeSettings(
  input?: Partial<ProjectRuntimeSettings> | null,
): ProjectRuntimeSettings {
  if (input?.accessPolicy !== undefined && !isProjectAccessPolicy(input.accessPolicy)) {
    throw new Error('Invalid project access policy');
  }
  return {
    routingMode: input?.routingMode || DEFAULT_PROJECT_RUNTIME_SETTINGS.routingMode,
    indexFile: input?.indexFile || DEFAULT_PROJECT_RUNTIME_SETTINGS.indexFile,
    assetPrefixes:
      input?.assetPrefixes?.filter(Boolean).map((item) => item.trim()).filter(Boolean) ||
      DEFAULT_PROJECT_RUNTIME_SETTINGS.assetPrefixes,
    accessPolicy: isProjectAccessPolicy(input?.accessPolicy)
      ? input.accessPolicy
      : DEFAULT_PROJECT_RUNTIME_SETTINGS.accessPolicy,
    displayName: normalizeOptionalText(input?.displayName),
    description: normalizeOptionalText(input?.description),
    ...(input?.analyticsConfig !== undefined
      ? { analyticsConfig: normalizeProjectAnalyticsConfig(input.analyticsConfig) }
      : {}),
  };
}

export function resolveProjectAnalyticsConfig(
  settings?: Pick<ProjectRuntimeSettings, 'analyticsConfig'> | null,
): ProjectAnalyticsConfig {
  return settings?.analyticsConfig
    ? normalizeProjectAnalyticsConfig(settings.analyticsConfig)
    : { ...DEFAULT_PROJECT_ANALYTICS_CONFIG };
}

export function parseProjectRuntimeEnvConfig() {
  const rawValue = process.env.RELEASE_PROJECT_RUNTIME_CONFIG?.trim();
  if (!rawValue) {
    return {};
  }

  try {
    const parsed = JSON.parse(rawValue) as Record<string, Partial<ProjectRuntimeSettings>>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    for (const settings of Object.values(parsed)) {
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)
        || ('accessPolicy' in settings && !isProjectAccessPolicy(settings.accessPolicy))) {
        throw new Error();
      }
    }
    return parsed;
  } catch {
    // Invalid settings may have been the only thing protecting a site.
    // A parser exception can include parts of the operator's raw input.
    throw new Error('Invalid RELEASE_PROJECT_RUNTIME_CONFIG');
  }
}

function matchesAssetPrefix(normalizedPath: string, prefix: string): boolean {
  const normalizedPrefix = prefix.trim().replace(/^\/+|\/+$/g, '');
  if (!normalizedPrefix) {
    return false;
  }

  if (normalizedPath === normalizedPrefix) {
    return true;
  }

  // Directory-like asset prefixes should only match on segment boundaries,
  // so `/static-page` and `/static%2Ffoo` still work as SPA routes.
  if (/^[a-z0-9_-]+$/i.test(normalizedPrefix)) {
    return normalizedPath.startsWith(`${normalizedPrefix}/`);
  }

  return normalizedPath.startsWith(normalizedPrefix);
}

export function isAssetLikePath(pathname: string, settings: ProjectRuntimeSettings): boolean {
  const normalizedPath = pathname.replace(/^\/+/, '');
  if (!normalizedPath) {
    return false;
  }

  const lastSegment = normalizedPath.split('/').filter(Boolean).pop() || '';

  if (lastSegment.includes('.')) {
    return true;
  }

  return settings.assetPrefixes.some((prefix) => matchesAssetPrefix(normalizedPath, prefix));
}

export function shouldServeSpaEntry(pathname: string, settings: ProjectRuntimeSettings): boolean {
  // A hash route never reaches the gateway. Only its document root maps to the entry.
  if (settings.routingMode === 'hash') return pathname === '/' || pathname === '';
  if (settings.routingMode !== 'history') {
    return false;
  }

  if (pathname === '/' || pathname === '') {
    return true;
  }

  return !isAssetLikePath(pathname, settings);
}
