import type { BuildReleaseStatus } from '../entities/build-release.entity';
import type { ProjectBuildMode } from '../entities/project-release-policy.entity';

export class ReleaseStateConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = 'ReleaseStateConflictError';
  }
}

type ReleaseState = {
  status: BuildReleaseStatus;
  isCurrent: boolean;
  activationModeSnapshot?: ProjectBuildMode;
};

export function classifyFinalizeTransition(
  state: ReleaseState,
): 'activate' | 'stage' | 'idempotent' {
  if (state.status === 'pending') {
    const buildMode = state.activationModeSnapshot ?? 'immediate';
    if (buildMode === 'stage') return 'stage';
    if (buildMode === 'immediate') return 'activate';
    throw new ReleaseStateConflictError(`未知的构建激活模式: ${String(buildMode)}`);
  }
  // The first response may be lost, then a different version may go live.
  // A confirmation retry must neither activate the old build nor report failure.
  if (state.status === 'uploaded' && !state.isCurrent) return 'idempotent';
  if (state.status === 'active' && state.isCurrent) return 'idempotent';
  throw new ReleaseStateConflictError(`当前构建状态 ${state.status} 不允许完成发布`);
}

export function classifyFailTransition(state: ReleaseState): 'transition' | 'idempotent' {
  if (state.status === 'pending') return 'transition';
  if (state.status === 'failed') return 'idempotent';
  throw new ReleaseStateConflictError(`当前构建状态 ${state.status} 不允许标记失败`);
}

export function classifyActivateTransition(state: ReleaseState): 'transition' | 'idempotent' {
  // Older rows kept status=active after losing isCurrent. They are equivalent
  // to an uploaded rollback candidate and remain safe to reactivate.
  if (state.status === 'uploaded' || (state.status === 'active' && !state.isCurrent)) {
    return 'transition';
  }
  if (state.status === 'active' && state.isCurrent) return 'idempotent';
  throw new ReleaseStateConflictError(`当前构建状态 ${state.status} 不允许切换上线`);
}
