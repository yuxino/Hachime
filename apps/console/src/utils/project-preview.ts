import type { ProjectOverview } from '../types';

type PreviewProject = Pick<ProjectOverview,
  'latestAvailableVersion' | 'latestAvailableUrl' |
  'currentVersion' | 'currentVersionUrl' | 'currentStatus'>;

function projectPageUrl(href: string | null | undefined) {
  if (!href) return null;
  try {
    const url = new URL(href);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function getProjectLivePage(project: Pick<ProjectOverview, 'liveUrl' | 'currentVersion' | 'currentStatus'>) {
  if (project.currentStatus !== 'active' || project.currentVersion == null || !Number.isSafeInteger(project.currentVersion) || project.currentVersion < 1) return null;
  const url = projectPageUrl(project.liveUrl);
  return url ? { href: url.href, domain: url.host } : null;
}

export function getProjectPreview(project: PreviewProject) {
  // Older APIs identify only the online version, which is the available fallback.
  const latestKnown = project.latestAvailableVersion !== undefined;
  const version = latestKnown ? project.latestAvailableVersion : project.currentVersion;
  const href = latestKnown ? project.latestAvailableUrl : project.currentVersionUrl;
  if (!latestKnown && project.currentStatus !== 'active' && project.currentStatus !== 'uploaded') return null;
  if (version == null || !Number.isSafeInteger(version) || version < 1 || !href) return null;

  const url = projectPageUrl(href);
  return url ? { href: url.href, version } : null;
}
