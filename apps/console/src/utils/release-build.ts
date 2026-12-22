import type { ReleaseBuild } from '../types';

export function isReleaseBuildPublishable(
  build: ReleaseBuild,
  isCurrent = build.isCurrent,
) {
  return !isCurrent && (build.status === 'uploaded' || build.status === 'active');
}
