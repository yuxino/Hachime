import { randomInt } from 'node:crypto';
import {
  classifyRolloutDevice,
  evaluateConditionalRolloutRules,
  normalizeConditionalRolloutRules,
  type ConditionalRolloutContext,
  type ConditionalRolloutMatch,
} from '../config/conditional-rollout';
import { getEnvironment } from '../config/env';
import type { ReleaseService } from './release.service';
import { releaseService } from './release.service';
import {
  projectReleasePolicyService,
  type ProjectReleasePolicyView,
  type ProjectReleaseBuildSummary,
  type ProjectReleasePolicyService,
} from './project-release-policy.service';
import {
  ROLLOUT_COOKIE_NAME,
  createRolloutCookieValue,
  verifyRolloutCookieValue,
} from '../utils/rollout-cookie';

export type RolloutRuntimeConfig = NonNullable<
  Awaited<ReturnType<ReleaseService['getRuntimeConfig']>>
>;

export type RolloutRequestContext = {
  project: string;
  version?: number;
  method: string;
  path: string;
  hostname: string;
  ip: string;
  userAgent?: string;
  secChUaMobile?: string;
  query: ConditionalRolloutContext['query'];
  cookies: ConditionalRolloutContext['cookies'];
  headers: ConditionalRolloutContext['headers'];
  isDocumentNavigation: boolean;
  responseKind: 'html' | 'asset' | 'runtime';
};

export type RolloutCookieAction =
  | { type: 'set'; value: string }
  | { type: 'clear' };

export type RolloutSelectionReason =
  | 'explicit-version'
  | 'policy-unavailable'
  | 'policy-inactive'
  | 'invalid-state'
  | 'excluded-request'
  | 'rule-match'
  | 'no-match'
  | 'sticky'
  | 'candidate-unavailable'
  | 'invalid-sticky'
  | 'no-sticky';

export type RolloutRequestSelection = {
  action: 'stable' | 'candidate';
  reason: RolloutSelectionReason;
  runtimeConfig: RolloutRuntimeConfig | null;
  stableRuntimeConfig: RolloutRuntimeConfig | null;
  cacheIsolation: boolean;
  matchedGroupId: string | null;
  cookieAction: RolloutCookieAction | null;
  stableFallbackCookieAction: RolloutCookieAction | null;
};

type RolloutPolicyReader = Pick<ProjectReleasePolicyService, 'getProjectPolicy'>;

type RolloutRuntimeReader = {
  getRuntimeConfig(project: string): Promise<RolloutRuntimeConfig | null>;
  getRuntimeConfigByVersion(
    project: string,
    version: number,
  ): Promise<RolloutRuntimeConfig | null>;
};

type RolloutRequestDependencies = {
  chooseBucket: () => number;
  policyReader: RolloutPolicyReader;
  runtimeReader: RolloutRuntimeReader;
  signingRootSecret: () => string;
  now: () => number;
};

type VerifiedRolloutSticky = NonNullable<ReturnType<typeof verifyRolloutCookieValue>>;

const defaultDependencies: RolloutRequestDependencies = {
  chooseBucket: () => randomInt(100),
  policyReader: projectReleasePolicyService,
  runtimeReader: releaseService,
  signingRootSecret: () => getEnvironment().adminToken,
  now: () => Date.now(),
};

function stableSelection(
  runtimeConfig: RolloutRuntimeConfig | null,
  reason: RolloutSelectionReason,
  cacheIsolation: boolean,
  cookieAction: RolloutCookieAction | null = null,
): RolloutRequestSelection {
  return {
    action: 'stable',
    reason,
    runtimeConfig,
    stableRuntimeConfig: runtimeConfig,
    cacheIsolation,
    matchedGroupId: null,
    cookieAction,
    stableFallbackCookieAction: null,
  };
}

function hasCandidateIntent(sticky: VerifiedRolloutSticky | null): sticky is VerifiedRolloutSticky {
  return Boolean(
    sticky
      && sticky.candidateBuildId !== sticky.stableBuildId
      && sticky.targetBuildId === sticky.candidateBuildId,
  );
}

function candidateUnavailableSelection(
  stable: RolloutRuntimeConfig | null,
  sticky: VerifiedRolloutSticky,
): RolloutRequestSelection {
  return {
    action: 'candidate',
    reason: 'candidate-unavailable',
    runtimeConfig: null,
    stableRuntimeConfig: stable,
    cacheIsolation: true,
    matchedGroupId: sticky.groupId,
    cookieAction: null,
    stableFallbackCookieAction: null,
  };
}

function isExcludedRequest(context: RolloutRequestContext): boolean {
  if (context.method.toUpperCase() !== 'GET') return true;
  if (classifyRolloutDevice(context.userAgent, context.secChUaMobile) === 'bot') return true;

  const path = context.path.toLowerCase();
  return path === '/robots.txt' || path.startsWith('/sitemap');
}

function isStableBuildCurrent(
  stable: RolloutRuntimeConfig,
  summary: ProjectReleaseBuildSummary | null,
): boolean {
  return Boolean(
    summary
      && summary.id === stable.id
      && summary.project === stable.project
      && summary.version === stable.version
      && summary.status === 'active'
      && summary.isCurrent
      && stable.status === 'active'
      && stable.isCurrent,
  );
}

function isCandidateSummaryAvailable(
  policy: ProjectReleasePolicyView,
): policy is ProjectReleasePolicyView & {
  candidateBuildId: number;
  candidateBuild: ProjectReleaseBuildSummary;
} {
  const candidate = policy.candidateBuild;
  return Boolean(
    candidate
      && policy.candidateBuildId === candidate.id
      && candidate.project === policy.project
      && (candidate.status === 'uploaded' || candidate.status === 'active')
      && !candidate.isCurrent,
  );
}

function isPolicyEnvelopeValid(
  context: RolloutRequestContext,
  policy: ProjectReleasePolicyView,
): boolean {
  return policy.project === context.project
    && (policy.buildMode === 'immediate' || policy.buildMode === 'stage')
    && typeof policy.enabled === 'boolean'
    && Number.isSafeInteger(policy.revision)
    && policy.revision >= 0;
}

function isPolicyUsable(
  context: RolloutRequestContext,
  stable: RolloutRuntimeConfig,
  policy: ProjectReleasePolicyView,
): policy is ProjectReleasePolicyView & {
  candidateBuildId: number;
  candidateBuild: ProjectReleaseBuildSummary;
} {
  return isPolicyEnvelopeValid(context, policy)
    && policy.buildMode === 'stage'
    && policy.enabled
    && isStableBuildCurrent(stable, policy.stableBuild)
    && isCandidateSummaryAvailable(policy);
}

function buildEvaluationContext(context: RolloutRequestContext): ConditionalRolloutContext {
  return {
    query: context.query,
    cookies: context.cookies,
    headers: context.headers,
    path: context.path,
    domain: context.hostname,
    ip: context.ip,
    device: classifyRolloutDevice(context.userAgent, context.secChUaMobile),
  };
}

function stickyMatchesPolicy(
  sticky: NonNullable<ReturnType<typeof verifyRolloutCookieValue>>,
  stable: RolloutRuntimeConfig,
  policy: ProjectReleasePolicyView & {
    candidateBuildId: number;
    candidateBuild: ProjectReleaseBuildSummary;
  },
): boolean {
  if (
    sticky.project !== policy.project
    || sticky.stableBuildId !== stable.id
    || sticky.candidateBuildId !== policy.candidateBuildId
  ) {
    return false;
  }

  if (sticky.revision !== policy.revision) {
    // An in-flight page may still need a lazy chunk after the operator
    // widens a simple percentage rule. Never infer intent for other rules.
    const [rule] = policy.rules.groups;
    const condition = rule?.conditions[0];
    return sticky.revision < policy.revision
      && policy.rules.groups.length === 1
      && rule.enabled && rule.id === sticky.groupId && rule.action === 'candidate'
      && rule.conditions.length === 1 && condition?.source === 'percentage'
      && sticky.targetBuildId === policy.candidateBuildId
      && sticky.bucket != null && sticky.bucket < condition.percent;
  }

  if (sticky.groupId === null) {
    return sticky.targetBuildId === stable.id;
  }

  const group = policy.rules.groups.find((entry) => entry.id === sticky.groupId);
  if (!group?.enabled) return false;
  return group.action === 'candidate'
    ? sticky.targetBuildId === policy.candidateBuildId
    : sticky.targetBuildId === stable.id;
}

export class RolloutRequestService {
  private readonly dependencies: RolloutRequestDependencies;

  constructor(dependencies: Partial<RolloutRequestDependencies> = {}) {
    this.dependencies = { ...defaultDependencies, ...dependencies };
  }

  async select(context: RolloutRequestContext): Promise<RolloutRequestSelection> {
    if (context.version !== undefined) {
      const runtimeConfig = await this.dependencies.runtimeReader.getRuntimeConfigByVersion(
        context.project,
        context.version,
      );
      return {
        action: 'stable',
        reason: 'explicit-version',
        runtimeConfig,
        stableRuntimeConfig: null,
        cacheIsolation: false,
        matchedGroupId: null,
        cookieAction: null,
        stableFallbackCookieAction: null,
      };
    }

    const stable = await this.dependencies.runtimeReader.getRuntimeConfig(context.project);
    const verifiedSticky = this.verifyStickyForSubresource(context);
    const failClosedCandidate = !isExcludedRequest(context)
      && hasCandidateIntent(verifiedSticky)
      && verifiedSticky?.targetBuildId !== stable?.id;
    let policy: ProjectReleasePolicyView;
    try {
      policy = await this.dependencies.policyReader.getProjectPolicy(context.project);
    } catch {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(stable, verifiedSticky);
      }
      return stableSelection(
        stable,
        'policy-unavailable',
        true,
        this.clearStickyForNavigation(context),
      );
    }

    if (!isPolicyEnvelopeValid(context, policy)) {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(stable, verifiedSticky);
      }
      return stableSelection(
        stable,
        'invalid-state',
        true,
        this.clearStickyForNavigation(context),
      );
    }
    const cacheIsolation = policy.buildMode === 'stage' || policy.enabled;
    if (!stable) {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(null, verifiedSticky);
      }
      const clearSticky = this.clearStickyForNavigation(context);
      return stableSelection(
        null,
        'invalid-state',
        cacheIsolation || clearSticky !== null,
        clearSticky,
      );
    }
    if (isExcludedRequest(context)) {
      const clearSticky = context.method.toUpperCase() === 'GET'
        ? this.clearStickyForNavigation(context)
        : null;
      return stableSelection(
        stable,
        'excluded-request',
        cacheIsolation || clearSticky !== null,
        clearSticky,
      );
    }
    if (!policy.enabled) {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(stable, verifiedSticky);
      }
      const clearSticky = this.clearStickyForNavigation(context);
      return stableSelection(
        stable,
        'policy-inactive',
        cacheIsolation || clearSticky !== null,
        clearSticky,
      );
    }
    if (!isPolicyUsable(context, stable, policy)) {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(stable, verifiedSticky);
      }
      return stableSelection(
        stable,
        'invalid-state',
        true,
        this.clearStickyForNavigation(context),
      );
    }

    let rules: typeof policy.rules;
    try {
      rules = normalizeConditionalRolloutRules(policy.rules);
    } catch {
      if (failClosedCandidate) {
        return candidateUnavailableSelection(stable, verifiedSticky);
      }
      return stableSelection(
        stable,
        'invalid-state',
        true,
        context.isDocumentNavigation
          ? this.createStableCookieAction(context, stable, policy)
          : null,
      );
    }

    if (context.isDocumentNavigation) {
      const sample = rules.groups.some(group =>
        group.enabled && group.conditions.some(condition => condition.source === 'percentage'));
      let bucket: number | undefined;
      if (sample) {
        const previous = this.readSticky(context);
        // Reapply all rules on every document. Reuse only the anonymous position
        // for this specific pair, so widening the percentage keeps the first cohort.
        if (previous?.project === context.project && previous.stableBuildId === stable.id
          && previous.candidateBuildId === policy.candidateBuildId) bucket = previous.bucket;
        bucket ??= this.dependencies.chooseBucket();
      }
      const match = evaluateConditionalRolloutRules(rules, { ...buildEvaluationContext(context), bucket });
      return this.selectForNavigation(context, stable, policy, match, bucket);
    }

    return this.selectForSubresource(context, stable, { ...policy, rules }, verifiedSticky);
  }

  private async selectForNavigation(
    context: RolloutRequestContext,
    stable: RolloutRuntimeConfig,
    policy: ProjectReleasePolicyView & {
      candidateBuildId: number;
      candidateBuild: ProjectReleaseBuildSummary;
    },
    match: ConditionalRolloutMatch | null,
    bucket?: number,
  ): Promise<RolloutRequestSelection> {
    const wantsCandidate = match?.action === 'candidate';
    let selected = stable;
    if (wantsCandidate) {
      const candidate = await this.loadCandidate(policy);
      if (!candidate) {
        return stableSelection(
          stable,
          'invalid-state',
          true,
          this.createStableCookieAction(context, stable, policy),
        );
      }
      selected = candidate;
    }

    let cookieValue: string;
    let stableFallbackCookieValue: string | null = null;
    try {
      const signingRootSecret = this.dependencies.signingRootSecret();
      const now = this.dependencies.now();
      const baseBinding = {
        ...(bucket == null ? {} : { bucket }),
        project: context.project,
        stableBuildId: stable.id,
        candidateBuildId: policy.candidateBuildId,
        revision: policy.revision,
      };
      cookieValue = createRolloutCookieValue({
        ...baseBinding,
        targetBuildId: selected.id,
        groupId: match?.groupId ?? null,
      }, signingRootSecret, now);
      if (wantsCandidate) {
        stableFallbackCookieValue = createRolloutCookieValue({
          ...baseBinding,
          targetBuildId: stable.id,
          groupId: null,
        }, signingRootSecret, now);
      }
    } catch {
      return stableSelection(stable, 'invalid-state', true, { type: 'clear' });
    }

    return {
      action: wantsCandidate ? 'candidate' : 'stable',
      reason: match ? 'rule-match' : 'no-match',
      runtimeConfig: selected,
      stableRuntimeConfig: stable,
      cacheIsolation: true,
      matchedGroupId: match?.groupId ?? null,
      cookieAction: { type: 'set', value: cookieValue },
      stableFallbackCookieAction: stableFallbackCookieValue
        ? { type: 'set', value: stableFallbackCookieValue }
        : null,
    };
  }

  private async selectForSubresource(
    context: RolloutRequestContext,
    stable: RolloutRuntimeConfig,
    policy: ProjectReleasePolicyView & {
      candidateBuildId: number;
      candidateBuild: ProjectReleaseBuildSummary;
    },
    sticky: VerifiedRolloutSticky | null,
  ): Promise<RolloutRequestSelection> {
    const rawSticky = context.cookies[ROLLOUT_COOKIE_NAME];
    if (typeof rawSticky !== 'string') {
      return stableSelection(stable, 'no-sticky', true);
    }
    if (!sticky) {
      return stableSelection(stable, 'invalid-sticky', true);
    }
    if (!stickyMatchesPolicy(sticky, stable, policy)) {
      return hasCandidateIntent(sticky)
        ? candidateUnavailableSelection(stable, sticky)
        : stableSelection(stable, 'invalid-sticky', true);
    }
    if (sticky.targetBuildId === stable.id) {
      return {
        ...stableSelection(stable, 'sticky', true),
        matchedGroupId: sticky.groupId,
      };
    }

    const candidate = await this.loadCandidate(policy);
    if (!candidate || candidate.id !== sticky.targetBuildId) {
      return candidateUnavailableSelection(stable, sticky);
    }
    return {
      action: 'candidate',
      reason: 'sticky',
      runtimeConfig: candidate,
      stableRuntimeConfig: stable,
      cacheIsolation: true,
      matchedGroupId: sticky.groupId,
      cookieAction: null,
      stableFallbackCookieAction: null,
    };
  }

  private verifyStickyForSubresource(
    context: RolloutRequestContext,
  ): VerifiedRolloutSticky | null {
    if (context.isDocumentNavigation) return null;
    return this.readSticky(context);
  }

  private readSticky(context: RolloutRequestContext): VerifiedRolloutSticky | null {
    const rawSticky = context.cookies[ROLLOUT_COOKIE_NAME];
    if (typeof rawSticky !== 'string') return null;
    try {
      return verifyRolloutCookieValue(
        rawSticky,
        this.dependencies.signingRootSecret(),
        this.dependencies.now(),
      );
    } catch {
      return null;
    }
  }

  private async loadCandidate(
    policy: ProjectReleasePolicyView & {
      candidateBuildId: number;
      candidateBuild: ProjectReleaseBuildSummary;
    },
  ): Promise<RolloutRuntimeConfig | null> {
    try {
      const candidate = await this.dependencies.runtimeReader.getRuntimeConfigByVersion(
        policy.project,
        policy.candidateBuild.version,
      );
      if (
        !candidate
        || candidate.id !== policy.candidateBuildId
        || candidate.project !== policy.project
        || candidate.version !== policy.candidateBuild.version
        || candidate.isCurrent
        || (candidate.status !== 'uploaded' && candidate.status !== 'active')
        || !candidate.publicUrl
        || !candidate.indexUrl
      ) {
        return null;
      }
      return candidate;
    } catch {
      return null;
    }
  }

  private clearStickyForNavigation(
    context: RolloutRequestContext,
  ): RolloutCookieAction | null {
    return context.isDocumentNavigation
      && typeof context.cookies[ROLLOUT_COOKIE_NAME] === 'string'
      ? { type: 'clear' }
      : null;
  }

  private createStableCookieAction(
    context: RolloutRequestContext,
    stable: RolloutRuntimeConfig,
    policy: ProjectReleasePolicyView & {
      candidateBuildId: number;
      candidateBuild: ProjectReleaseBuildSummary;
    },
  ): RolloutCookieAction {
    try {
      return {
        type: 'set',
        value: createRolloutCookieValue({
          project: context.project,
          stableBuildId: stable.id,
          candidateBuildId: policy.candidateBuildId,
          revision: policy.revision,
          targetBuildId: stable.id,
          groupId: null,
        }, this.dependencies.signingRootSecret(), this.dependencies.now()),
      };
    } catch {
      return { type: 'clear' };
    }
  }
}

export const rolloutRequestService = new RolloutRequestService();
