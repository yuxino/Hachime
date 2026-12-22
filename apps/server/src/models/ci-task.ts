export type CiTaskKind = 'bootstrap' | 'release';
export type CiTaskStatus = 'queued' | 'in_progress' | 'completed' | 'unknown';

export type CiTaskStep = {
  number: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
};

export type CiTaskJob = {
  id: string;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  steps: CiTaskStep[];
};

export type CiTask = {
  id: number;
  provider: 'github';
  kind: CiTaskKind;
  project: string;
  displayName: string | null;
  repository: string;
  workflowRunId: string;
  workflowUrl: string;
  status: CiTaskStatus;
  conclusion: string | null;
  jobs: CiTaskJob[];
  providerUpdatedAt: Date | null;
  runStartedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
