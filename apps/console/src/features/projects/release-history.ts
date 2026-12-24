import type { ReleaseBuild } from '../../types';
import { isPreviewId, releaseLabel } from '../../utils/release-identity';

// A higher sequence number describes allocation order, not rollout history.
// Only trust the gateway's activation timestamp or an explicit non-legacy row.
export function activationHistory(build: ReleaseBuild) {
  const at = build.activatedAt;
  if (typeof at === 'string' && Number.isFinite(Date.parse(at)) &&
      new Date(at).toISOString() === at.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z')) return 'previous';
  if (build.status === 'uploaded' && at === null && isPreviewId(build.previewId) &&
      'legacyPreview' in build && build.legacyPreview === false) return 'staged';
  return 'unknown';
}

export function uploadLabel(build: ReleaseBuild, activeRolloutVersion?: number | null) {
  const history = activationHistory(build);
  if (history === 'staged' && build.version === activeRolloutVersion) return '尚未全量';
  return history === 'previous' ? '曾上线' : history === 'staged' ? '待上线' : '已上传';
}

export function activationAction(build: ReleaseBuild, currentVersion: number | null, candidate: boolean) {
  const history = activationHistory(build);
  if (candidate || history === 'staged') {
    return { kind: 'promote', label: `全量发布 ${releaseLabel(build)}` } as const;
  }
  if (history === 'previous' && currentVersion != null && build.version < currentVersion) {
    return { kind: 'rollback', label: `回滚到 ${releaseLabel(build)}` } as const;
  }
  return { kind: 'switch', label: `切换到 ${releaseLabel(build)}` } as const;
}
