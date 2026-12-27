export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export type ProjectDeploySource = 'github' | 'gitlab' | 'cli' | 'console';

export interface ReleaseIdentity {
  previewId?: string | null;
  versionLabel?: string | null;
}

export interface ReleaseBuild extends ReleaseIdentity {
  id: number;
  activationModeSnapshot?: RolloutBuildMode;
  project?: string;
  version: number;
  status: 'pending' | 'uploaded' | 'active' | 'failed' | 'deleting';
  failureReason?: string | null;
  ossPrefix?: string;
  publicUrl?: string | null;
  liveDomain?: string | null;
  liveUrl?: string | null;
  versionDomain?: string | null;
  versionUrl?: string | null;
  iconUrl?: string | null;
  createdAt: string;
  activatedAt: string | null;
  isCurrent: boolean;
  deploySource?: ProjectDeploySource;
  buildInfo?: Record<string, unknown> | null;
}

export interface RuntimeConfig extends ReleaseIdentity {
  deploySource?: ProjectDeploySource;
  project: string;
  version: number;
  status?: string;
  routingMode?: 'history' | 'hash' | 'static';
  indexFile?: string;
  assetPrefixes?: string[];
  ossPrefix?: string;
  publicUrl?: string | null;
  indexUrl: string | null;
  liveDomain?: string | null;
  liveUrl?: string | null;
  versionDomain?: string | null;
  versionUrl?: string | null;
  iconUrl?: string | null;
  activatedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
  buildInfo?: Record<string, unknown> | null;
}

export type InjectPosition = 'head-start' | 'head-end' | 'body-start' | 'body-end';

export interface ScriptVariableDefinition {
  key: string;
  label: string;
}

export interface ScriptLibrary {
  id: number;
  name: string;
  description: string | null;
  category: string;
  scriptContent: string;
  scriptVariables: ScriptVariableDefinition[] | null;
  defaultInjectPosition: InjectPosition;
  defaultEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ScriptUsageSummary {
  scriptId: number;
  enabledProjectCount: number;
  disabledProjectCount: number;
  totalProjectCount: number;
  overriddenProjectCount: number;
}

export interface ScriptProjectStatus {
  project: string;
  displayName: string | null;
  liveDomain: string | null;
  defaultEnabled: boolean;
  effectiveEnabled: boolean;
  inherited: boolean;
  localConfigId: number | null;
  localEnabled: boolean | null;
  localVariableKeys: string[];
  isEnvironment?: boolean;
  matchesDefault: boolean;
  hasVariableValues: boolean;
  defaultInjectPosition: InjectPosition;
  customInjectPosition: InjectPosition | null;
  effectiveInjectPosition: InjectPosition;
}

export interface ProjectScriptConfig {
  id: number | null;
  project: string;
  scriptId: number;
  enabled: boolean;
  defaultEnabled: boolean;
  customInjectPosition: InjectPosition | null;
  variableValues: Record<string, string> | null;
  script: ScriptLibrary;
  source: 'project' | 'global';
  inherited: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface ProjectAnalyticsConfig {
  enabled: boolean;
  collectVitals: boolean;
  collectErrors: boolean;
  collectEngagement: boolean;
  collectAutoEvents: boolean;
}

export interface ProjectRecentAnalytics {
  days: number;
  pageViews: number;
  uniqueVisitors: number | null;
  errorCount: number | null;
  daily: number[];
}

export interface ProjectRuntimeSettings {
  routingMode: 'history' | 'hash' | 'static';
  indexFile: string;
  assetPrefixes: string[];
  accessPolicy: 'public' | 'passcode' | 'offline';
  displayName: string | null;
  description: string | null;
  analyticsConfig?: ProjectAnalyticsConfig;
}

export interface ProjectOverview {
  project: string;
  isEnvironment?: boolean;
  displayName: string | null;
  description: string | null;
  routingMode: 'history' | 'hash' | 'static';
  indexFile: string;
  accessPolicy: 'public' | 'passcode' | 'offline';
  domainCount?: number;
  enabledDomainCount?: number;
  liveDomain: string | null;
  liveUrl: string | null;
  iconUrl: string | null;
  currentVersion: number | null;
  currentVersionLabel?: string | null;
  currentPreviewId?: string | null;
  currentVersionDomain: string | null;
  currentVersionUrl: string | null;
  currentStatus: ReleaseBuild['status'] | null;
  lastBuildVersion: number | null;
  lastBuildLabel?: string | null;
  lastBuildPreviewId?: string | null;
  lastBuildStatus: ReleaseBuild['status'] | null;
  lastBuildActivatedAt?: string | null;
  lastBuildAt: string | null;
  deploySource?: ProjectDeploySource;
  latestAvailableVersion?: number | null;
  latestAvailableLabel?: string | null;
  latestAvailablePreviewId?: string | null;
  latestAvailableUrl?: string | null;
  buildMode?: 'immediate' | 'stage';
  rolloutEnabled?: boolean;
  rolloutCandidateVersion?: number | null;
  rolloutCandidateLabel?: string | null;
  rolloutCandidatePreviewId?: string | null;
  rolloutRuleCount?: number;
  recentAnalytics?: ProjectRecentAnalytics;
}

export interface DomainBinding {
  id: number;
  host: string;
  project: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BootstrapTemplate = 'react-ts' | 'vue-ts' | 'slidev';

type CiTaskKind = 'bootstrap' | 'release';
type CiTaskStatus = 'queued' | 'in_progress' | 'completed' | 'unknown';

export interface CiTaskStep {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
}

export interface CiTaskJob {
  id: string;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  steps: CiTaskStep[];
}

export interface CiTaskJobLog {
  taskId: number;
  jobId: string;
  available: boolean;
  content: string;
  truncated: boolean;
  fetchedAt: string;
  source: 'github' | 'runner';
}

export interface CiTask {
  id: number;
  kind: CiTaskKind;
  project: string;
  releaseId: number | null;
  version: number | null;
  displayName: string | null;
  repository: string;
  workflowRunId: string;
  workflowUrl: string;
  status: CiTaskStatus;
  conclusion: string | null;
  createdAt: string;
  runStartedAt: string | null;
  completedAt: string | null;
  jobs: CiTaskJob[];
}

export interface BootstrapProjectTask {
  project: string;
  displayName: string;
  description: string | null;
  template: BootstrapTemplate;
  visibility: 'private' | 'public';
  repositoryUrl: string;
  workflowUrl: string;
  task?: CiTask;
}

export interface ProjectDeleteResult {
  project: string;
  deletedBuildCount: number;
  deletedDomainBindingCount: number;
  deletedScriptConfigCount: number;
  deletedRuntimeConfigCount: number;
  deletedOssObjectCount: number;
  repositoryDeleted?: boolean;
  repositoryUrl?: string;
}

export interface ProjectBuildDispatchResult {
  project: string;
  repositoryUrl: string;
  workflowUrl: string;
  workflowRunId: number;
  task?: CiTask;
}

type RolloutBuildMode = 'immediate' | 'stage';
type RolloutMatchMode = 'all' | 'any';
export type RolloutAction = 'stable' | 'candidate';
export type RolloutKeyValueOperator = 'exists' | 'equals' | 'oneOf';
export type RolloutDevice = 'mobile' | 'tablet' | 'desktop' | 'bot';
type RolloutKeyedSource = 'query' | 'cookie' | 'header';

type RolloutKeyedConditionFor<Source extends RolloutKeyedSource> =
  | { source: Source; key: string; operator: 'exists' }
  | { source: Source; key: string; operator: 'equals'; value: string }
  | { source: Source; key: string; operator: 'oneOf'; values: string[] };

type RolloutQueryCondition = RolloutKeyedConditionFor<'query'>;
type RolloutCookieCondition = RolloutKeyedConditionFor<'cookie'>;
type RolloutHeaderCondition = RolloutKeyedConditionFor<'header'>;

interface RolloutPathCondition {
  source: 'path';
  operator: 'equals' | 'prefix';
  value: string;
}

interface RolloutDomainCondition {
  source: 'domain';
  operator: 'equals' | 'suffix';
  value: string;
}

interface RolloutDeviceCondition {
  source: 'device';
  devices: RolloutDevice[];
}

interface RolloutIpCondition {
  source: 'ip';
  cidrs: string[];
}

export type ConditionalRolloutCondition =
  | RolloutQueryCondition
  | RolloutCookieCondition
  | RolloutHeaderCondition
  | RolloutPathCondition
  | RolloutDomainCondition
  | { source: 'percentage'; percent: number }
  | RolloutDeviceCondition
  | RolloutIpCondition;

export interface RolloutRuleGroup {
  id: string;
  name: string;
  enabled: boolean;
  match: RolloutMatchMode;
  action: RolloutAction;
  conditions: ConditionalRolloutCondition[];
}

interface ConditionalRolloutRules {
  schemaVersion: 1;
  groups: RolloutRuleGroup[];
}

export interface ProjectReleasePolicy {
  project: string;
  buildMode: RolloutBuildMode;
  enabled: boolean;
  revision: number;
  candidateBuildId: number | null;
  rules: ConditionalRolloutRules;
  stableBuild?: ReleaseBuild | null;
  candidateBuild?: ReleaseBuild | null;
  createdAt?: string;
  updatedAt?: string;
}

export type RolloutPolicyDraft = Pick<
  ProjectReleasePolicy,
  'buildMode' | 'enabled' | 'candidateBuildId' | 'rules'
>;

export interface UpdateProjectReleasePolicyInput extends RolloutPolicyDraft {
  expectedRevision: number;
}

export interface RolloutPolicyRevisionInput {
  expectedRevision: number;
}
export type ProjectAnalytics = {
  project: string;
  days: 7 | 30;
  timezone: 'UTC';
  enabled: boolean;
  totalPageViews: number;
  daily: { date: string; pageViews: number }[];
  pages: { path: string; pageViews: number }[];
  referrers: { host: string; pageViews: number }[];
};

export type AnalyticsDimension = 'project' | 'path' | 'referrer' | 'country' | 'region' | 'city' | 'operator' | 'device' | 'browser' | 'os' | 'language';
export type AnalyticsDashboardFilters = Partial<Record<AnalyticsDimension, string>> & { from: string; to: string };
export type AnalyticsBreakdownMetric = 'pv' | 'uv';
export type AnalyticsCount = { pageViews: number; uniqueVisitors?: number | null; identifiedPageViews?: number; uvComplete?: boolean };
export type AnalyticsBreakdown = ({ value: string } & AnalyticsCount)[];
export type AnalyticsTrafficMetric = { pageViews: number; uniqueVisitors: number | null; identifiedPageViews: number; uvComplete: boolean };
export type AnalyticsTraffic = Record<'bots' | 'nonBots' | 'unclassified', AnalyticsTrafficMetric>;
export type AnalyticsDashboard = {
  enabled: boolean;
  traffic?: AnalyticsTraffic;
  excludedProjects?: string[];
  breakdownMetric?: AnalyticsBreakdownMetric;
  timezone: 'Asia/Shanghai';
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  filters: Partial<Record<AnalyticsDimension, string>>;
  metrics: { pageViews: number; previousPageViews: number; uniqueVisitors?: number | null; previousUniqueVisitors?: number | null; changePercent: number | null; activeProjects: number; knownCountries: number };
  daily: { date: string; pageViews: number; previousPageViews: number; uniqueVisitors?: number | null; previousUniqueVisitors?: number | null }[];
  hours: ({ hour: number } & AnalyticsCount)[];
  breakdowns: Record<'projects' | 'pages' | 'referrers' | 'countries' | 'regions' | 'cities' | 'operators' | 'devices' | 'browsers' | 'os' | 'languages', AnalyticsBreakdown>;
  network: { configured: boolean; available: boolean; provider?: 'ipinfo' | 'ipwhois' | null };
  geography: { configured: boolean; available: boolean; provider?: 'ipinfo' | 'ipwhois' | null };
  coverage: { geoPageViews: number; unknownGeoPageViews: number; overflowPageViews: number; scopeOverflowPageViews: number; comparisonComplete: boolean; identifiedPageViews?: number; previousIdentifiedPageViews?: number; uvComplete?: boolean; previousUvComplete?: boolean };
  generatedAt: string;
};

type AttributionCounts = { pageViews: number; actions: number; actionVisits: number };
export interface AnalyticsAttributionReport {
  enabled: boolean;
  unavailableReason?: 'schema';
  timezone: 'Asia/Shanghai';
  range: AnalyticsDashboard['range'];
  filters: AnalyticsDashboard['filters'];
  event: string | null;
  packages: boolean;
  eventNames: string[];
  totals: AttributionCounts;
  sources: (AttributionCounts & { referrer: string })[];
  evidence?: {
    unknownActions: number;
    taggedActions: number;
    inAppActions: number;
    channels: (AttributionCounts & { source: string })[];
    moreChannels: boolean;
  };
  coverage: {
    directViews: number;
    directTagged: number;
    directInApp: number;
    captureLimited: boolean;
    moreSources: boolean;
  };
}

export interface AnalyticsAcquisitionReport {
  enabled: boolean;
  unavailableReason?: 'schema';
  timezone: 'UTC';
  range: { from: string; to: string };
  filters: Partial<Record<AnalyticsDimension, string>>;
  generatedAt: string;
  totals: {
    pageViews: number;
    entries: number;
    unknownReferrerPageViews?: number;
    utmPageViews: number;
    appContainerPageViews: number;
    referrerUrlPageViews: number;
    overflowPageViews: number;
  };
  utmSources: { source: string; pageViews: number; entries: number }[];
  utmCampaigns: { source: string; medium: string; campaign: string; pageViews: number; entries: number }[];
  referrerUrls: { url: string; host: string; pageViews: number; entries: number }[];
  appContainers: { container: string; pageViews: number; entries: number; unknownReferrerPageViews: number }[];
}

export interface AnalyticsVitalSummary {
  samples: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
  goodRate: number | null;
}

export interface AnalyticsQualityError {
  fingerprint: string;
  project: string;
  releaseVersion: number;
  rolloutVariant: string;
  errorName: string;
  errorMessage: string;
  sourcePath: string;
  line: number;
  col: number;
  samplePath: string;
  occurrences: number;
  affectedSessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AnalyticsQualityReport {
  enabled: boolean;
  unavailableReason?: 'schema';
  timezone: 'UTC';
  range: { from: string; to: string };
  filters: Partial<Record<AnalyticsDimension, string>>;
  generatedAt: string;
  errorsUnavailable?: boolean;
  engagement: {
    pageViews: number;
    engagementSamples: number;
    avgActiveDurationMs: number | null;
    avgScrollDepth: number | null;
    scroll50Rate: number | null;
    scroll90Rate: number | null;
    bounceRate: number | null;
  };
  vitals: Record<'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp', AnalyticsVitalSummary>;
  pages: {
    path: string;
    pageViews: number;
    engagementSamples: number;
    avgActiveDurationMs: number | null;
    avgScrollDepth: number | null;
    bounceRate: number | null;
    lcpP75: number | null;
  }[];
  viewports: { bucket: string; pageViews: number }[];
  colorSchemes: { scheme: string; pageViews: number }[];
  errors: AnalyticsQualityError[];
}

export interface AnalyticsReleaseVariantMetrics {
  version: number | null;
  variant: string;
  pageViews: number;
  engagementSamples: number;
  avgActiveDurationMs: number | null;
  avgScrollDepth: number | null;
  bounceRate: number | null;
  vitals: {
    ttfbP75: number | null;
    fcpP75: number | null;
    lcpP75: number | null;
    clsP75: number | null;
    inpP75: number | null;
    lcpGoodRate: number | null;
  };
  errorOccurrences: number;
  affectedSessions: number;
  errorRate: number | null;
}

export interface AnalyticsReleaseComparisonReport {
  enabled: boolean;
  unavailableReason?: 'schema';
  timezone: 'UTC';
  project: string;
  range: { from: string; to: string };
  generatedAt: string;
  stable: AnalyticsReleaseVariantMetrics;
  candidate: AnalyticsReleaseVariantMetrics;
  versions: AnalyticsReleaseVariantMetrics[];
}
