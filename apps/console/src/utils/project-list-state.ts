import { locale } from '../i18n/locale';
import type { ProjectOverview } from '../types';

export type ProjectStatusFilter = 'all' | 'healthy' | 'attention' | 'offline';
export type ProjectSort = 'recent' | 'name' | 'attention';

export function readProjectListState(search: string) {
  const params = new URLSearchParams(search);
  const status = params.get('status');
  const sort = params.get('sort');
  const page = Number(params.get('page'));
  return {
    query: params.get('q') || '',
    status: (status === 'healthy' || status === 'attention' || status === 'offline' ? status : 'all') as ProjectStatusFilter,
    sort: (sort === 'name' || sort === 'attention' ? sort : 'recent') as ProjectSort,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

export function isProjectOffline(project: ProjectOverview) {
  if (project.lastBuildStatus === 'deleting') return true;
  if (project.accessPolicy === 'offline') return true;
  if (project.domainCount != null && project.domainCount > 0 && project.enabledDomainCount === 0) return true;
  return false;
}

export function projectNeedsAttention(project: ProjectOverview) {
  if (project.lastBuildStatus === 'deleting') return true;
  if (isProjectOffline(project)) return false;
  return project.currentVersion == null || project.currentStatus === 'failed' ||
    project.currentStatus === 'pending' || ['failed', 'pending'].includes(project.lastBuildStatus || '') ||
    (project.lastBuildStatus === 'uploaded' && !project.lastBuildActivatedAt);
}

export function sortProjects(projects: readonly ProjectOverview[], sort: ProjectSort) {
  return [...projects].sort((a, b) => {
    const offlineDiff = Number(isProjectOffline(a)) - Number(isProjectOffline(b));
    if (offlineDiff) return offlineDiff;
    if (sort === 'attention') {
      const priority = Number(projectNeedsAttention(b)) - Number(projectNeedsAttention(a));
      if (priority) return priority;
    }
    if (sort !== 'name') {
      const time = (Date.parse(b.lastBuildAt || '') || 0) - (Date.parse(a.lastBuildAt || '') || 0);
      if (time) return time;
    }
    return (a.displayName || a.project).localeCompare(b.displayName || b.project, locale()) || a.project.localeCompare(b.project);
  });
}
