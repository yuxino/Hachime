const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  Pragma: 'no-cache',
} as const;

export function getProjectHtmlCacheHeaders(
  isProtected: boolean,
  isolateRollout = false,
): Record<string, string> {
  if (isolateRollout) {
    return { ...NO_STORE_HEADERS };
  }

  if (isProtected) {
    return {
      ...NO_STORE_HEADERS,
    };
  }

  return {
    'Cache-Control': 'public, max-age=60',
  };
}

export function getProjectAssetCacheHeaders(
  isolateRollout: boolean,
): Record<string, string> {
  if (isolateRollout) {
    return {
      ...NO_STORE_HEADERS,
    };
  }

  return {
    'Cache-Control': 'public, max-age=31536000, immutable',
  };
}
