import type { ProjectOverview, ReleaseIdentity } from '../types';

export function isPreviewId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
}

export function isVersionTag(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}._+/-]{0,47}$/u.test(value);
}

// All-digit identifiers are possible. Never round them through a JS number.
export function parseReleaseRoute(value: string | null) {
  if (isPreviewId(value)) return value;
  if (!value || !/^\d+$/.test(value)) return null;
  const version = Number(value);
  return Number.isSafeInteger(version) && version > 0 ? version : null;
}

type Release = ReleaseIdentity & { version: number };

// The API resolves a tag, commit, or short preview ID. Labels are display-only,
// and the old version number is retained for servers without public identifiers.
export function releaseLabel(build: Release) {
  const label = build.versionLabel;
  if (isVersionTag(label)) return label;
  return isPreviewId(build.previewId) ? build.previewId.slice(0, 10) : 'v' + build.version;
}

export function releaseHint(build: Release) {
  const short = isPreviewId(build.previewId) ? build.previewId.slice(0, 10) : null;
  return short && short !== releaseLabel(build) ? short : null;
}

export function overviewRelease(project: Partial<ProjectOverview> | null, version: number): Release {
  if (project) {
    const entry = [
      [project.currentVersion, project.currentVersionLabel, project.currentPreviewId],
      [project.latestAvailableVersion, project.latestAvailableLabel, project.latestAvailablePreviewId],
      [project.lastBuildVersion, project.lastBuildLabel, project.lastBuildPreviewId],
      [project.rolloutCandidateVersion, project.rolloutCandidateLabel, project.rolloutCandidatePreviewId],
    ] as const;
    for (const [number, versionLabel, previewId] of entry) {
      if (version === number && (versionLabel || isPreviewId(previewId))) return { version, versionLabel, previewId };
    }
  }
  return { version };
}

export function releaseAt(version: number, project: Partial<ProjectOverview> | null, build?: Release | null): Release {
  return build?.version === version && (build.versionLabel || isPreviewId(build.previewId))
    ? build : overviewRelease(project, version);
}

export function releaseRoute(build: Release) {
  return isPreviewId(build.previewId) ? build.previewId : build.version;
}
