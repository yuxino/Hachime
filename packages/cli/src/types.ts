export type CliCommand =
  | 'release'
  | 'deploy'
  | 'reserve'
  | 'fail-pending'
  | 'init'
  | 'login'
  | 'ls'
  | 'versions'
  | 'rollback'
  | 'pass'
  | 'rm'
  | 'help';

export type AccessPolicyFlag = 'on' | 'off' | 'offline' | '';

export type ParsedArgs = {
  command: CliCommand;
  project: string;
  dir: string;
  noIndexCheck: boolean;
  force: boolean;
  build?: boolean;
  preview?: boolean;
  pass?: AccessPolicyFlag;
  api?: string;
  releaseToken?: string;
  adminToken?: string;
  positionals?: string[];
};

export type GitHubContext = {
  repository: string | null;
  sha: string | null;
  ref: string | null;
  refName: string | null;
  actor: string | null;
  workflow: string | null;
  runId: string | null;
  runNumber: string | null;
  runAttempt: string | null;
  runUrl: string | null;
};

export type GitLabContext = {
  serverUrl: string;
  repository: string;
  projectId: string;
  projectUrl: string;
  ref: string | null;
  sha: string | null;
  pipelineId: string;
  pipelineUrl: string;
  jobId: string | null;
  jobUrl: string | null;
};

export type DeploySource = 'github' | 'gitlab' | 'cli';

export type BuildInfo = {
  project: string;
  artifactDir: string;
  nodeVersion: string;
  createdAt: string;
  gitBranch: string | null;
  gitCommit: string | null;
  gitTag?: string;
  deploySource?: DeploySource;
  sourceRepository?: string;
  github: GitHubContext;
  gitlab?: GitLabContext;
};

export type SourceMetadata = {
  repository: string;
  ref: string;
  sha: string;
};

export type OssConfig = {
  region: string;
  accessKeyId: string;
  accessKeySecret: string;
  bucket: string;
  endpoint: string | null;
  internalEndpoint: string | null;
  timeout: number;
};

export type ReservedBuild = {
  activationModeSnapshot?: 'stage' | 'immediate';
  canGuardAccessByBuild?: boolean;
  previewId?: string | null;
  versionLabel?: string | null;
  createdAt?: string;
  buildInfo?: BuildInfo | null;
  id: string | number;
  version: string | number;
  ossPrefix: string;
  project: string;
  publicUrl: string;
  ossBucket: string;
  ossRegion: string;
  ossEndpoint?: string | null;
  liveDomain?: string | null;
  liveUrl?: string | null;
  versionDomain?: string | null;
  versionUrl?: string | null;
  status?: 'pending' | 'uploaded' | 'active' | 'failed';
  isCurrent?: boolean;
};

export type PresignedUploadItem = {
  path: string;
  objectKey: string;
  url: string;
  headers: Record<string, string>;
};

export type PresignedUploadBatch = {
  buildId: number;
  project: string;
  version: number;
  ossPrefix: string;
  expiresIn: number;
  urls: PresignedUploadItem[];
};

export type ReleaseFinalizePayload = {
  buildInfo: BuildInfo & {
    fileCount: number;
    manifestRequired?: true;
  };
};

export type ReleaseState = {
  previewOnly?: true;
  apiBaseUrl?: string;
  requestKey?: string;
  project: string;
  reservedBuild: ReservedBuild;
  buildInfo: BuildInfo;
  phase?: 'reserved' | 'finalize-attempted';
  // Empty means no --pass. Older pending confirmations lack this field.
  finalizePass?: AccessPolicyFlag;
  finalizePayload?: ReleaseFinalizePayload;
};

export type HachimeCliConfig = {
  apiBaseUrl?: string;
  releaseToken?: string;
  adminToken?: string;
};
