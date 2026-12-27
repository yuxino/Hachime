import type { BrowserDirectoryFilters, BrowserDirectoryReport } from '../features/analytics/browser-directory-types';
import { validLinkSourceEvidence } from '../features/analytics/analytics-source';
import type {
  ApiResponse,
  AnalyticsAcquisitionReport,
  AnalyticsAttributionReport,
  AnalyticsDashboard,
  AnalyticsDashboardFilters,
  AnalyticsQualityReport,
  AnalyticsReleaseComparisonReport,
  CiTask,
  CiTaskJobLog,
  InjectPosition,
  ProjectAnalyticsConfig,
  ProjectOverview,
  ProjectAnalytics,
  DomainBinding,
  BootstrapProjectTask,
  BootstrapTemplate,
  ProjectBuildDispatchResult,
  ProjectDeleteResult,
  ProjectReleasePolicy,
  RolloutPolicyRevisionInput,
  ScriptProjectStatus,
  ProjectScriptConfig,
  ProjectRuntimeSettings,
  ReleaseBuild,
  RuntimeConfig,
  ScriptLibrary,
  ScriptVariableDefinition,
  ScriptUsageSummary,
  UpdateProjectReleasePolicyInput,
} from '../types';
import { ADMIN_ACCESS_FORBIDDEN_EVENT, discardPendingAdminResponses, getAdminSessionGeneration, getAdminToken, invalidateAdminSession } from './admin-session';
import type { AnalyticsProjectTrends } from '../features/analytics/project-trends-types';
import type { ClientIpEvidence, VisitorFilters, VisitorReport, BehaviorFilters, BehaviorReport, BehaviorScope, FunnelConfiguration, FunnelReport } from '../features/analytics/behavior-types';
import { sameStep, validStep, validRecentVisits, validVisitorId, validPageUrl, validTarget, validGeoEvidence, validClientIpEvidence } from '../features/analytics/behavior-model';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api/v1';
export const RELEASE_PROJECT = import.meta.env.VITE_RELEASE_PROJECT || 'mofu';

export class ApiError extends Error {
  readonly status: number;
  readonly data: unknown;
  readonly outcomeUnknown: boolean;

  constructor(message: string, status: number, data: unknown = null, outcomeUnknown = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    this.outcomeUnknown = outcomeUnknown;
  }
}

type RequestBehavior = {
  invalidateSessionOnUnauthorized?: boolean;
  // A bounded reader can reject large payloads before they reach JSON.parse.
  readJson?: (response: Response) => Promise<unknown>;
};

export type AdminSessionStatus = {
  authenticated: boolean;
  authRequired?: boolean;
};

export async function request<T>(
  url: string,
  init?: RequestInit,
  behavior?: RequestBehavior,
): Promise<T> {
  const headers = new Headers(init?.headers);
  const adminToken = getAdminToken();
  const sessionGeneration = getAdminSessionGeneration();

  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (adminToken) {
    headers.set('Authorization', `Bearer ${adminToken}`);
  }

  const writing = !['GET', 'HEAD'].includes(init?.method?.toUpperCase() || 'GET');
  const controller = new AbortController();
  const caller = init?.signal;
  caller?.throwIfAborted();
  const combined = caller && typeof AbortSignal.any === 'function';
  const signal = combined ? AbortSignal.any([caller, controller.signal]) : controller.signal;
  const deadline = setTimeout(() => controller.abort(), writing ? 60_000 : 25_000);
  const cancel = () => {
    clearTimeout(deadline);
    if (!combined) controller.abort();
  };
  caller?.addEventListener('abort', cancel, { once: true });
  const uncertain = '操作结果尚未确认，请先刷新核对，避免重复提交。';
  let response: Response;
  let payload: ApiResponse<T> | null;
  try {
    response = await fetch(API_BASE_URL + url, {
      ...init, cache: 'no-store', headers, signal,
    });
    payload = response.ok && behavior?.readJson
      ? await behavior.readJson(response) as ApiResponse<T>
      : await response.json().catch(() => null);
    // Some transports still deliver a late response after cancellation.
    signal.throwIfAborted();
  } catch (error) {
    init?.signal?.throwIfAborted();
    if (error instanceof ApiError) throw error;
    const reason = controller.signal.aborted ? '请求超时。' : '无法连接服务，请检查网络。';
    throw new ApiError(reason + (writing ? uncertain : '请稍后重试。'), 0, null, writing);
  } finally {
    clearTimeout(deadline);
    init?.signal?.removeEventListener('abort', cancel);
  }

  if (sessionGeneration !== getAdminSessionGeneration() || adminToken !== getAdminToken()) {
    throw new ApiError('登录状态已变更，请重新加载。', 401);
  }

  if (!response.ok || !payload || payload.code !== 0) {
    if (response.status === 401 && behavior?.invalidateSessionOnUnauthorized !== false) {
      invalidateAdminSession(adminToken);
    }

    if (response.status === 403 && typeof window !== 'undefined') {
      discardPendingAdminResponses();
      window.dispatchEvent(new Event(ADMIN_ACCESS_FORBIDDEN_EVENT));
    }

    const status = response.status;
    const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
    const unavailable = [502, 503, 504].includes(status);
    const invalid = response.ok && typeof payload?.code !== 'number';
    const unknown = writing && (unavailable || invalid || status === 408 || (status >= 500 && !message));
    const fallback = status === 429 ? '请求过于频繁，请稍后重试。'
      : status === 413 ? '提交内容过大，请缩减内容后重试。'
      : status === 401 ? '登录已失效，请重新登录。'
      : status === 403 ? '当前账号没有操作权限。'
      : invalid ? '服务返回了无法识别的内容，请检查接口地址或刷新页面。'
      : unavailable ? '服务暂时不可用。' + (writing ? '' : '请稍后重试。')
      : '请求失败（HTTP ' + status + '），请检查服务状态。';
    throw new ApiError(
      (message || fallback) + (unknown ? uncertain : ''),
      status,
      status === 401 || status === 403 ? null : payload?.data ?? null,
      unknown,
    );
  }

  return payload.data;
}

export function getProjectAnalytics(project: string, days: 7 | 30 = 7, signal?: AbortSignal) {
  return request<ProjectAnalytics>(`/analytics/projects/${encodeURIComponent(project)}?days=${days}`, { signal });
}

export function getReleaseBuilds(project = RELEASE_PROJECT) {
  return request<ReleaseBuild[]>(`/releases/projects/${project}/builds?limit=10`);
}

export type ReleaseBuildPage = {
  items: ReleaseBuild[];
  nextCursor: string | null;
  hasMore: boolean;
};

export type ReleaseBuildHistoryStatus = 'all' | 'ready' | 'pending' | 'failed';

export async function getReleaseBuildPage(
  project: string,
  options: { cursor?: string | null; status?: ReleaseBuildHistoryStatus; query?: string; limit?: number } = {},
  signal?: AbortSignal,
) {
  const search = new URLSearchParams({ pagination: 'cursor', limit: String(options.limit ?? 25) });
  if (options.cursor) search.set('beforeVersion', options.cursor);
  if (options.status && options.status !== 'all') search.set('status', options.status);
  if (options.query?.trim()) search.set('query', options.query.trim());
  const page = await request<ReleaseBuildPage>(`/releases/projects/${encodeURIComponent(project)}/builds?${search}`, { signal });
  if (!page || !Array.isArray(page.items) || typeof page.hasMore !== 'boolean') {
    throw new Error('服务端尚未返回分页历史，请更新服务端后重试。');
  }
  if (page.hasMore && (!page.items.length || !page.nextCursor || !/^\d+$/.test(page.nextCursor) || !Number.isSafeInteger(Number(page.nextCursor)) || Number(page.nextCursor) < 1 || (options.cursor != null && Number(page.nextCursor) >= Number(options.cursor)))) {
    throw new Error('历史分页位置无效，请重新读取。');
  }
  return page;
}

export async function getReleaseBuildDetail(version: number | string, project = RELEASE_PROJECT) {
  const build = await request<ReleaseBuild>(`/releases/projects/${encodeURIComponent(project)}/builds/version/${encodeURIComponent(version)}`);
  if (typeof version === 'string' && (build?.previewId !== version || !Number.isSafeInteger(build.version) ||
    build.version < 1 || (build.project != null && build.project !== project))) {
    throw new ApiError('版本信息不匹配，请刷新项目后重试。', 409);
  }
  return build;
}

export function getRuntimeConfig(project = RELEASE_PROJECT) {
  return request<RuntimeConfig>(`/releases/projects/${project}/runtime`);
}

export function getProjectRuntimeSettings(project = RELEASE_PROJECT) {
  return request<ProjectRuntimeSettings>(`/releases/projects/${project}/runtime-settings`);
}

export function updateProjectRuntimeSettings(
  project = RELEASE_PROJECT,
  data?: {
    routingMode?: 'history' | 'hash' | 'static';
    indexFile?: string;
    assetPrefixes?: string[];
    accessPolicy?: 'public' | 'passcode' | 'offline';
    displayName?: string | null;
    description?: string | null;
    analyticsConfig?: Partial<ProjectAnalyticsConfig> | null;
  },
) {
  return request<ProjectRuntimeSettings>(`/releases/projects/${project}/runtime-settings`, {
    method: 'PUT',
    body: JSON.stringify(data || {}),
  });
}

export function activateReleaseBuild(buildId: number, project: string, snapshot: {
  expectedCurrentBuildId: number | null;
  expectedRevision: number;
}) {
  return request<ReleaseBuild>(`/releases/projects/${project}/builds/${buildId}/activate`, {
    method: 'POST',
    body: JSON.stringify(snapshot),
  });
}

export function getProjectOverviews() {
  return request<ProjectOverview[]>('/releases/projects/overview');
}

export function getCiTasks(filters: {
  project?: string;
  kind?: CiTask['kind'];
  version?: number;
  limit?: number;
} = {}) {
  const search = new URLSearchParams();
  if (filters.project) search.set('project', filters.project);
  if (filters.kind) search.set('kind', filters.kind);
  if (filters.version != null) search.set('version', String(filters.version));
  if (filters.limit != null) search.set('limit', String(filters.limit));
  const query = search.toString();
  return request<CiTask[]>(`/ci/tasks${query ? `?${query}` : ''}`);
}

export function getCiTask(id: number) {
  return request<CiTask>(`/ci/tasks/${id}`);
}

export function getCiJobLogs(taskId: number, jobId: string, signal?: AbortSignal) {
  return request<CiTaskJobLog>(
    `/ci/tasks/${taskId}/jobs/${encodeURIComponent(jobId)}/logs`,
    { signal, cache: 'no-store' },
  );
}

export function verifyAdminSession(signal?: AbortSignal) {
  return request<AdminSessionStatus>(
    '/admin/session',
    { signal, cache: 'no-store' },
    { invalidateSessionOnUnauthorized: false },
  );
}

export function createBootstrapProject(data: {
  project: string;
  displayName: string;
  description?: string | null;
  template: BootstrapTemplate;
  visibility?: 'private' | 'public';
}) {
  return request<BootstrapProjectTask>('/bootstrap/projects', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export function deleteProject(project = RELEASE_PROJECT, options?: { deleteRepository?: boolean; expectedRepository?: string }) {
  return request<ProjectDeleteResult>(`/releases/projects/${project}`, {
    method: 'DELETE',
    body: JSON.stringify(options || {}),
  });
}

export function dispatchProjectBuild(project = RELEASE_PROJECT) {
  return request<ProjectBuildDispatchResult>(`/releases/projects/${project}/dispatch-build`, {
    method: 'POST',
  });
}

export function getProjectReleasePolicy(project = RELEASE_PROJECT) {
  return request<ProjectReleasePolicy>(`/releases/projects/${project}/rollout-policy`);
}

export function updateProjectReleasePolicy(
  project: string,
  data: UpdateProjectReleasePolicyInput,
) {
  return request<ProjectReleasePolicy>(`/releases/projects/${project}/rollout-policy`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export function promoteProjectReleaseCandidate(
  project: string,
  data: RolloutPolicyRevisionInput,
) {
  return request<ProjectReleasePolicy>(`/releases/projects/${project}/rollout-policy/promote`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export function discardProjectReleaseCandidate(
  project: string,
  data: RolloutPolicyRevisionInput,
) {
  return request<ProjectReleasePolicy>(`/releases/projects/${project}/rollout-policy/discard`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export function getProjectDomainBindings(project = RELEASE_PROJECT) {
  return request<DomainBinding[]>(`/releases/projects/${project}/domain-bindings`);
}

export function createProjectDomainBinding(
  project = RELEASE_PROJECT,
  data?: { host: string; enabled?: boolean },
) {
  return request<DomainBinding>(`/releases/projects/${project}/domain-bindings`, {
    method: 'POST',
    body: JSON.stringify(data || {}),
  });
}

export function updateProjectDomainBinding(
  project = RELEASE_PROJECT,
  id?: number,
  data?: { host?: string; enabled?: boolean },
) {
  return request<DomainBinding>(`/releases/projects/${project}/domain-bindings/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data || {}),
  });
}

export function deleteProjectDomainBinding(project = RELEASE_PROJECT, id?: number) {
  return request<null>(`/releases/projects/${project}/domain-bindings/${id}`, {
    method: 'DELETE',
  });
}

export function getScriptLibrary() {
  return request<ScriptLibrary[]>('/script-library');
}

export function getScriptUsageSummaries() {
  return request<ScriptUsageSummary[]>('/script-library/usage-summaries');
}

export async function getScriptProjectStatuses(id: number): Promise<ScriptProjectStatus[]> {
  type Row = Omit<ScriptProjectStatus, 'localVariableKeys'> & {
    localVariableKeys?: string[];
    localVariableValues?: Record<string, string> | null;
  };
  const rows = await request<Row[]>(`/script-library/${id}/projects?view=summary`);
  // Older gateways ignore the view parameter. Strip values before they reach the query cache.
  return rows.map(({ localVariableValues, ...status }) => ({
    ...status,
    localVariableKeys: status.localVariableKeys ?? Object.entries(localVariableValues ?? {})
      .filter(([, value]) => value.trim()).map(([key]) => key),
  }));
}

export function createScriptLibrary(data: {
  name: string;
  description?: string | null;
  category?: string;
  scriptContent: string;
  scriptVariables?: ScriptVariableDefinition[];
  defaultInjectPosition?: InjectPosition;
  defaultEnabled?: boolean;
}) {
  return request<ScriptLibrary>('/script-library', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export function updateScriptLibrary(
  id: number,
  data: {
    name?: string;
    description?: string | null;
    category?: string;
    scriptContent?: string;
    scriptVariables?: ScriptVariableDefinition[];
    defaultInjectPosition?: InjectPosition;
    defaultEnabled?: boolean;
  },
) {
  return request<ScriptLibrary>(`/script-library/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export function deleteScriptLibrary(id: number) {
  return request<null>(`/script-library/${id}`, {
    method: 'DELETE',
  });
}

export async function getProjectScripts(
  project = RELEASE_PROJECT,
  { scriptId, signal }: { scriptId?: number; signal?: AbortSignal } = {},
) {
  const query = scriptId == null ? '' : `?scriptId=${scriptId}`;
  const rows = await request<ProjectScriptConfig[]>(`/releases/projects/${encodeURIComponent(project)}/scripts${query}`, { signal });
  if (rows.some(row => row.project !== project || row.scriptId !== row.script.id)) {
    throw new Error('项目脚本配置已变化，请刷新后重试');
  }
  // Older gateways can return all scripts even on a single-script read.
  return scriptId == null ? rows : rows.filter(row => row.scriptId === scriptId);
}

export function addScriptToProject(
  scriptId: number,
  project = RELEASE_PROJECT,
  data?: {
    customInjectPosition?: InjectPosition | null;
    enabled?: boolean;
    variableValues?: Record<string, string> | null;
  },
) {
  return request<ProjectScriptConfig>(`/releases/projects/${project}/scripts`, {
    method: 'POST',
    body: JSON.stringify({
      scriptId,
      ...data,
    }),
  });
}

export function updateProjectScript(
  configId: number,
  project = RELEASE_PROJECT,
  data?: {
    customInjectPosition?: InjectPosition | null;
    enabled?: boolean;
    variableValues?: Record<string, string> | null;
  },
) {
  return request<ProjectScriptConfig>(`/releases/projects/${project}/scripts/${configId}`, {
    method: 'PUT',
    body: JSON.stringify(data || {}),
  });
}

export function removeProjectScript(configId: number, project = RELEASE_PROJECT) {
  return request<null>(`/releases/projects/${project}/scripts/${configId}`, {
    method: 'DELETE',
  });
}

export async function getAnalyticsDashboard(filters: AnalyticsDashboardFilters, signal?: AbortSignal, breakdownMetric: 'pv' | 'uv' = 'pv') {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  if (breakdownMetric === 'uv') params.set('breakdownMetric', 'uv');
  const data = await request<AnalyticsDashboard>(`/analytics/dashboard?${params}`, { signal });
  if (data.timezone !== 'Asia/Shanghai') throw new Error('统计服务尚未切换为北京时间，请更新服务后重试。');
  if (breakdownMetric === 'uv' && data.breakdownMetric !== 'uv') throw new Error('统计服务尚未提供 UV 分布，请更新服务后重试。');
  if (data.traffic !== undefined && !validTraffic(data.traffic)) throw new Error('流量分类数据无效，请刷新后重试。');
  return data;
}

export async function getAnalyticsProjectTrends(filters: AnalyticsDashboardFilters, signal?: AbortSignal) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const data = await request<AnalyticsProjectTrends>(`/analytics/project-trends?${params}`, { signal });
  if (!data || !Array.isArray(data.projects) || !data.range || !data.filters || !data.previousRange || typeof data.enabled !== 'boolean' || data.timezone !== 'Asia/Shanghai' || typeof data.comparisonComplete !== 'boolean'
    || data.projects.some((project) => !project || typeof project.project !== 'string' || !Number.isFinite(project.pageViews) || project.pageViews < 0 || !Number.isFinite(project.previousPageViews) || project.previousPageViews < 0 || !Array.isArray(project.daily) || project.daily.some((day) => !day || typeof day.date !== 'string' || !Number.isFinite(day.pageViews) || day.pageViews < 0 || !Number.isFinite(day.previousPageViews) || day.previousPageViews < 0))) {
    throw new Error('全部项目趋势数据格式无效，请确认统计服务已更新后重试。');
  }
  if ((data.traffic !== undefined && !validTraffic(data.traffic)) || data.projects.some(project => project.traffic !== undefined && !validTraffic(project.traffic))) throw new Error('流量分类数据无效，请刷新后重试。');
  return data;
}

function validTraffic(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  return ['bots', 'nonBots', 'unclassified'].every(key => {
    const group = (value as Record<string, unknown>)[key];
    if (!group || typeof group !== 'object') return false;
    const { pageViews, uniqueVisitors, identifiedPageViews, uvComplete } = group as Record<string, unknown>;
    return validCount(pageViews) && validCount(identifiedPageViews) && identifiedPageViews <= pageViews
      && (uniqueVisitors === null ? pageViews > 0 && identifiedPageViews === 0 : validCount(uniqueVisitors) && uniqueVisitors <= identifiedPageViews && (identifiedPageViews > 0 || pageViews === 0))
      && uvComplete === (pageViews === identifiedPageViews);
  });
}

function behaviorParams(filters: BehaviorFilters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => Boolean(value)) as [string, string][]);
}

const validCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function verifyBehaviorScope(data: BehaviorScope, filters: BehaviorFilters) {
  if (!data || data.timezone !== 'Asia/Shanghai' || typeof data.enabled !== 'boolean' || !data.coverage
    || data.range?.from !== filters.from || data.range?.to !== filters.to || !data.filters
    || Object.entries(filters).some(([key, value]) => !['from', 'to'].includes(key) && value !== data.filters[key as keyof typeof data.filters])
    || Object.entries(data.filters).some(([key, value]) => value !== filters[key as keyof BehaviorFilters])
    || typeof data.coverage.truncated !== 'boolean' || !validCount(data.coverage.eventLimit)
    || !validCount(data.coverage.botEventsExcluded)) {
    throw new Error('行为数据与当前范围不一致，请刷新后重试。');
  }
}

export async function getAnalyticsBehavior(filters: BehaviorFilters, signal?: AbortSignal) {
  const data = await request<BehaviorReport>(`/analytics/behavior?${behaviorParams(filters)}`, { signal });
  verifyBehaviorScope(data, filters);
  if (!data.totals || !['visits', 'pageViews', 'events'].every(key => validCount(data.totals[key as keyof typeof data.totals]))
    || !Array.isArray(data.journeys) || !Array.isArray(data.nodes)
    || (data.recentVisits !== undefined && !validRecentVisits(data.recentVisits, data.totals.visits))
    || data.nodes.some(node => !validStep(node) || !validCount(node.visits))
    || data.journeys.some(path => !Array.isArray(path.steps) || !path.steps.length || path.steps.length > 5 || !path.steps.every(validStep) || !validCount(path.visits) || typeof path.continued !== 'boolean')) {
    throw new Error('访问路径数据格式无效，请确认统计服务已更新。');
  }
  if (data.pageTitles !== undefined && (!data.pageTitles || Array.isArray(data.pageTitles) || typeof data.pageTitles !== 'object'
    || Object.entries(data.pageTitles).some(([path, title]) => !validStep({ type: 'path', value: path }) || typeof title !== 'string' || title.length > 180))) {
    throw new Error('页面名称格式无效，请刷新后重试。');
  }
  const activity = data.activity;
  if (activity !== undefined && (!activity || !['visits', 'singlePageVisits', 'multiPageVisits', 'eventVisits'].every(key => validCount(activity[key as 'visits']))
    || activity.visits > data.totals.visits || activity.singlePageVisits + activity.multiPageVisits > activity.visits || activity.eventVisits > activity.visits
    || !Array.isArray(activity.pages) || activity.pages.length > 200 || activity.pages.some(page => !page || !validStep({ type: 'path', value: page.path })
      || ![page.visits, page.entries, page.lastObserved].every(validCount) || page.visits > activity.visits || page.entries > page.visits || page.lastObserved > page.visits
      || !Array.isArray(page.next) || page.next.length > 50 || page.next.some(step => !validStep(step) || !validCount(step.visits) || step.visits > page.visits)))) {
    throw new Error('内容与后续数据格式无效，请刷新后重试。');
  }
  return data;
}

export async function getAnalyticsFunnel(filters: BehaviorFilters, config: FunnelConfiguration, signal?: AbortSignal) {
  const params = behaviorParams(filters);
  params.set('steps', JSON.stringify(config.steps));
  params.set('windowMinutes', String(config.windowMinutes));
  const data = await request<FunnelReport>(`/analytics/funnel?${params}`, { signal });
  verifyBehaviorScope(data, filters);
  if (data.windowMinutes !== config.windowMinutes || !Array.isArray(data.steps) || data.steps.length !== config.steps.length
    || data.steps.some((step, index) => !validStep(step) || !sameStep(step, config.steps[index]) || !validCount(step.visits) || !validCount(step.dropped)
      || (index > 0 && (step.visits > data.steps[index - 1].visits || step.dropped !== data.steps[index - 1].visits - step.visits)))) {
    throw new Error('漏斗数据格式无效，请刷新后重试。');
  }
  return data;
}


export async function getAnalyticsVisitor(filters: VisitorFilters, signal?: AbortSignal) {
  if (!validVisitorId(filters.visitorId)) throw new Error('访客 ID 格式无效。');
  const data = await request<VisitorReport>(`/analytics/visitor?${new URLSearchParams(filters)}`, { signal });
  const validTime = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const scope = filters.visitorId.startsWith('shared:') ? 'shared' : 'site';
  if (!data || data.visitorId !== filters.visitorId || data.identityScope !== scope || data.timezone !== 'Asia/Shanghai'
    || typeof data.enabled !== 'boolean' || data.range?.from !== filters.from || data.range?.to !== filters.to
    || !validTime(data.generatedAt) || !data.coverage || typeof data.coverage.truncated !== 'boolean'
    || !validCount(data.coverage.eventLimit) || data.coverage.eventLimit > 20000 || data.coverage.eventLimit < 1
    || !data.totals || ![data.totals.projects, data.totals.visits, data.totals.pageViews, data.totals.events].every(validCount)
    || !Array.isArray(data.records) || data.records.length > data.coverage.eventLimit
    || data.records.some(record => !record || record.visitorId !== filters.visitorId || record.identityScope !== scope || !validGeoEvidence(record) || !validClientIpEvidence(record) || (record.context !== undefined && (!validGeoEvidence(record.context) || !validLinkSourceEvidence(record.context) || !validClientIpEvidence(record.context)))
      || typeof record.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(record.project)
      || (scope === 'site' && record.project !== filters.visitorId.split(':')[1])
      || typeof record.visitId !== 'string' || !/^[a-f0-9]{64}$/i.test(record.visitId)
      || !validTime(record.occurredAt) || !['pageview', 'event'].includes(record.type)
      || !validStep({ type: 'path', value: record.path }) || typeof record.eventName !== 'string'
      || (record.type === 'event' && !validStep({ type: 'event', value: record.eventName }))
      || (record.clientIp !== null && (typeof record.clientIp !== 'string' || record.clientIp.length > 45))
      || (record.pageUrl !== null && !validPageUrl(record.pageUrl))
      || (record.target !== '' && !validTarget(record.target)))) {
    throw new Error('访客记录与当前 ID 或日期范围不一致，请刷新后重试。');
  }
  const from = Date.parse(`${filters.from}T00:00:00+08:00`), to = Date.parse(`${filters.to}T00:00:00+08:00`) + 86400000;
  if (data.records.some((record, index) => Date.parse(record.occurredAt) < from || Date.parse(record.occurredAt) >= to
      || (index > 0 && Date.parse(record.occurredAt) > Date.parse(data.records[index - 1].occurredAt)))
    || data.totals.projects !== new Set(data.records.map(record => record.project)).size
    || data.totals.visits !== new Set(data.records.map(record => `${record.project}:${record.visitId}`)).size
    || data.totals.pageViews !== data.records.filter(record => record.type === 'pageview').length
    || data.totals.events !== data.records.filter(record => record.type === 'event').length) {
    throw new Error('访客记录统计不一致，请刷新后重试。');
  }
  return data;
}

export type AnalyticsBrowserContext = ClientIpEvidence & {
  sharedDomain: string | null;
  clientIp: string | null;
  network: { country: string; region: string; city: string; operator: string };
  geolocation?: { configured: boolean; available: boolean; provider: 'ipinfo' | 'ipwhois' | null; queriedAt: string | null; cacheHit: boolean };
};
export async function getAnalyticsBrowserContext(signal?: AbortSignal) {
  const data = await request<AnalyticsBrowserContext>('/analytics/browser-context', { signal });
  if (!data || !validClientIpEvidence(data) || (data.sharedDomain !== null && typeof data.sharedDomain !== 'string')
    || (data.clientIp !== null && typeof data.clientIp !== 'string')
    || !data.network || !['country', 'region', 'city', 'operator'].every(key => typeof data.network[key as keyof typeof data.network] === 'string')) {
    throw new Error('无法核对当前浏览器。');
  }
  const geo = data.geolocation;
  if (geo !== undefined && (!geo || typeof geo.configured !== 'boolean' || typeof geo.available !== 'boolean'
    || ![null, 'ipinfo', 'ipwhois'].includes(geo.provider) || typeof geo.cacheHit !== 'boolean'
    || (geo.queriedAt !== null && typeof geo.queriedAt !== 'string') || !validGeoEvidence({ geoQueriedAt: geo.queriedAt })
    || (geo.available && (!geo.configured || geo.provider === null || geo.queriedAt === null)))) {
    throw new Error('地区查询依据暂时无法读取。');
  }
  return data;
}


export async function getAnalyticsBrowsers(filters: BrowserDirectoryFilters, signal?: AbortSignal) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, String(value)]));
  const data = await request<BrowserDirectoryReport>(`/analytics/browsers?${params}`, { signal });
  const scope = Object.fromEntries(Object.entries(filters).filter(([key, value]) => !['from', 'to', 'activity', 'search', 'offset', 'limit', 'sort'].includes(key) && value !== undefined && value !== ''));
  const sort = filters.sort ?? 'recent';
  const sortValue = (row: BrowserDirectoryReport['browsers'][number]) => sort === 'visits' ? row.visits : sort === 'pageviews' ? row.pageViews : sort === 'downloads' ? row.downloadClicks : Date.parse(row.lastEventAt);
  const validTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const from = Date.parse(`${filters.from}T00:00:00+08:00`), to = Date.parse(`${filters.to}T00:00:00+08:00`) + 86400000;
  const inRange = (value: unknown) => validTime(value) && Date.parse(value) >= from && Date.parse(value) < to;
  const validProject = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value) && value.toLowerCase() !== 'mofu';
  if (!data || data.timezone !== 'Asia/Shanghai' || typeof data.enabled !== 'boolean' || !validTime(data.generatedAt)
    || data.range?.from !== filters.from || data.range?.to !== filters.to || !data.filters
    || Object.entries(scope).some(([key, value]) => data.filters[key as keyof typeof data.filters] !== value)
    || Object.entries(data.filters).some(([key, value]) => scope[key] !== value)
    || !Array.isArray(data.excludedProjects) || !data.excludedProjects.includes('mofu')
    || !data.coverage || typeof data.coverage.truncated !== 'boolean' || typeof data.coverage.captureLimited !== 'boolean'
    || ![data.coverage.scannedEvents, data.coverage.botEventsExcluded, data.coverage.missingIdentityEvents, data.coverage.partialVisits].every(validCount)
    || (data.coverage.eventLimit === null ? data.coverage.truncated : !validCount(data.coverage.eventLimit) || data.coverage.eventLimit < 1 || data.coverage.eventLimit > 20000 || data.coverage.scannedEvents > data.coverage.eventLimit)
    || !data.totals || !Object.values(data.totals).every(validCount)
    || !['browsers', 'visits', 'pageViews', 'events', 'repeatBrowsers', 'multiPageBrowsers', 'downloadBrowsers', 'downloadClicks', 'outboundBrowsers', 'outboundClicks'].every(key => key in data.totals)
    || !data.unidentified || ![data.unidentified.visits, data.unidentified.pageViews, data.unidentified.events].every(validCount)
    || !data.pagination || ![data.pagination.offset, data.pagination.limit, data.pagination.matched].every(validCount)
    || data.pagination.offset !== (filters.offset ?? 0) || data.pagination.limit !== (filters.limit ?? 50)
    || (data.pagination.sort ?? 'recent') !== sort
    || data.pagination.matched > data.totals.browsers
    || !Array.isArray(data.browsers) || data.browsers.length > data.pagination.limit
    || data.browsers.length !== Math.max(0, Math.min(data.pagination.limit, data.pagination.matched - data.pagination.offset))
    || new Set(data.browsers.map(row => row?.visitorId)).size !== data.browsers.length) {
    throw new Error('浏览器目录与当前筛选或日期范围不一致，请刷新后重试。');
  }
  if (data.totals.repeatBrowsers > data.totals.browsers || data.totals.multiPageBrowsers > data.totals.browsers
    || data.totals.downloadBrowsers > data.totals.browsers || data.totals.outboundBrowsers > data.totals.browsers
    || data.totals.visits > data.totals.pageViews + data.totals.events || data.totals.downloadClicks + data.totals.outboundClicks > data.totals.events
    || data.browsers.some((row, index) => !row || !validVisitorId(row.visitorId) || row.identityScope !== (row.visitorId.startsWith('shared:') ? 'shared' : 'site')
      || !inRange(row.firstEventAt) || !inRange(row.lastEventAt) || Date.parse(row.firstEventAt) > Date.parse(row.lastEventAt)
      || index > 0 && (sortValue(row) > sortValue(data.browsers[index - 1]) || sortValue(row) === sortValue(data.browsers[index - 1]) && Date.parse(row.lastEventAt) > Date.parse(data.browsers[index - 1].lastEventAt))
      || !Array.isArray(row.projects) || !row.projects.length || row.projects.some(value => !validProject(value) || filters.project && value !== filters.project)
      || row.identityScope === 'site' && row.projects.some(value => value !== row.visitorId.split(':')[1])
      || ![row.visits, row.partialVisits, row.pageViews, row.events, row.multiPageVisits, row.downloadClicks, row.outboundClicks].every(validCount)
      || row.visits < 1 || row.visits > row.pageViews + row.events || row.partialVisits > row.visits || row.multiPageVisits > row.visits
      || row.downloadClicks + row.outboundClicks > row.events
      || !Array.isArray(row.sources) || row.sources.length > 3 || row.sources.some(value => typeof value !== 'string' || value.length > 512)
      || !row.latestContext || !validGeoEvidence(row.latestContext) || !validClientIpEvidence(row.latestContext) || !validLinkSourceEvidence(row.latestContext)
      || ['country', 'region', 'city', 'language'].some(key => typeof row.latestContext?.[key as keyof typeof row.latestContext] !== 'string')
      || !row.recentVisit || !validProject(row.recentVisit.project) || !row.projects.includes(row.recentVisit.project)
      || typeof row.recentVisit.visitId !== 'string' || !/^[a-f0-9]{64}$/i.test(row.recentVisit.visitId)
      || !inRange(row.recentVisit.firstEventAt) || !inRange(row.recentVisit.lastEventAt) || Date.parse(row.recentVisit.firstEventAt) > Date.parse(row.recentVisit.lastEventAt)
      || typeof row.recentVisit.partial !== 'boolean' || !validCount(row.recentVisit.totalSteps)
      || !Array.isArray(row.recentVisit.trail) || row.recentVisit.trail.length < 1 || row.recentVisit.trail.length > 5 || row.recentVisit.totalSteps < row.recentVisit.trail.length
      || row.recentVisit.trail.some(step => !validStep(step) || step.pageUrl !== undefined && !validPageUrl(step.pageUrl) || step.title !== undefined && (typeof step.title !== 'string' || step.title.length > 180)))) {
    throw new Error('浏览器目录统计或记录格式无效，请确认服务已更新。');
  }
  return data;
}

export async function getAnalyticsAttribution(
  filters: AnalyticsDashboardFilters,
  selection: string,
  signal?: AbortSignal,
): Promise<AnalyticsAttributionReport> {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  // ':' is outside the custom event alphabet, so this cannot shadow a user event.
  const packages = selection === 'download:package';
  const event = packages ? 'download' : selection;
  if (event) params.set('event', event);
  if (packages) params.set('target', 'package');
  const data = await request<AnalyticsAttributionReport>(`/analytics/attribution?${params}`, { signal });
  const valid = (row: AnalyticsAttributionReport['totals']) =>
    row && [row.pageViews, row.actions, row.actionVisits].every(validCount) && row.actionVisits <= row.actions;
  const coverage = data?.coverage;
  if (!data?.range || !data.filters || typeof data.enabled !== 'boolean' || data.event !== (event || null)
    || data.packages !== packages || !valid(data.totals) || !coverage
    || ![coverage.directViews, coverage.directTagged, coverage.directInApp].every(validCount)
    || coverage.directViews > data.totals.pageViews || coverage.directTagged > coverage.directViews
    || coverage.directInApp > coverage.directViews || typeof coverage.captureLimited !== 'boolean'
    || typeof coverage.moreSources !== 'boolean' || !Array.isArray(data.sources) || data.sources.length > 20
    || data.sources.some(row => !valid(row) || typeof row.referrer !== 'string' || !row.referrer
      || row.actions > data.totals.actions || row.pageViews > data.totals.pageViews || row.actionVisits > data.totals.actionVisits)
    || !Array.isArray(data.eventNames) || data.eventNames.length > 30
    || data.eventNames.some(name => typeof name !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,49}$/u.test(name))) {
    throw new Error('来源与操作数据无效，请刷新后重试。');
  }
  // Earlier servers omit the whole extension. Partial data must not look like measured zeros.
  const evidence = data.evidence;
  if (evidence !== undefined && (!evidence
    || ![evidence.unknownActions, evidence.taggedActions, evidence.inAppActions].every(validCount)
    || evidence.unknownActions > data.totals.actions || evidence.taggedActions > evidence.unknownActions
    || evidence.inAppActions > evidence.unknownActions || typeof evidence.moreChannels !== 'boolean'
    || !Array.isArray(evidence.channels) || evidence.channels.length > 10
    || evidence.channels.some(row => !valid(row) || typeof row.source !== 'string'
      || !/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u.test(row.source) || /^\d+(?:\.\d+){3}$/.test(row.source)
      || row.actionVisits > data.totals.actionVisits)
    || new Set(evidence.channels.map(row => row.source)).size !== evidence.channels.length
    || evidence.channels.reduce((sum, row) => sum + row.actions, 0) > data.totals.actions
    || evidence.channels.reduce((sum, row) => sum + row.pageViews, 0) > data.totals.pageViews)) {
    throw new Error('来源与操作数据无效，请刷新后重试。');
  }
  return data;
}

export async function getAnalyticsAcquisition(
  filters: AnalyticsDashboardFilters,
  signal?: AbortSignal,
): Promise<AnalyticsAcquisitionReport> {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  return request<AnalyticsAcquisitionReport>(`/analytics/acquisition?${params}`, { signal });
}

export async function getAnalyticsQuality(
  filters: AnalyticsDashboardFilters,
  options: { releaseVersion?: number | null; rolloutVariant?: 'stable' | 'candidate' | 'preview' | null } = {},
  signal?: AbortSignal,
): Promise<AnalyticsQualityReport> {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  if (options.releaseVersion) params.set('releaseVersion', String(options.releaseVersion));
  if (options.rolloutVariant) params.set('rolloutVariant', options.rolloutVariant);
  return request<AnalyticsQualityReport>(`/analytics/quality?${params}`, { signal });
}

export async function getAnalyticsReleaseComparison(
  project: string,
  range: { from: string; to: string },
  options: { stableVersion?: number | null; candidateVersion?: number | null } = {},
  signal?: AbortSignal,
): Promise<AnalyticsReleaseComparisonReport> {
  const params = new URLSearchParams({ project, from: range.from, to: range.to });
  if (options.stableVersion) params.set('stableVersion', String(options.stableVersion));
  if (options.candidateVersion) params.set('candidateVersion', String(options.candidateVersion));
  return request<AnalyticsReleaseComparisonReport>(`/analytics/release-comparison?${params}`, { signal });
}
