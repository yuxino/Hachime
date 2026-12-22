import { isExactGitHubActionsRunUrl } from './dispatch-task-persistence';

export const BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY = 'mofu.bootstrap-dispatch-recovery.v1';
export const BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS = 5_000;
export const BOOTSTRAP_DISPATCH_RECOVERY_POLL_WINDOW_MS = 30 * 60_000;

const BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_VERSION = 1;
const MAX_STORED_RECOVERIES = 16;
const MAX_STORED_RECOVERIES_LENGTH = 50_000;

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type BootstrapDispatchRecovery = {
  project: string;
  displayName: string;
  workflowRunId: number;
  workflowUrl: string;
  recordedAt: number;
};

export function loadBootstrapDispatchRecoveries(
  storage?: SessionStorage,
): BootstrapDispatchRecovery[] {
  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) return [];

  try {
    const raw = sessionStorage.getItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_RECOVERIES_LENGTH) return [];
    const payload = JSON.parse(raw) as unknown;
    if (
      !isRecord(payload) ||
      payload.version !== BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_VERSION ||
      !Array.isArray(payload.recoveries)
    ) {
      return [];
    }
    return normalizeRecoveries(payload.recoveries);
  } catch {
    return [];
  }
}

export function saveBootstrapDispatchRecoveries(
  recoveries: readonly BootstrapDispatchRecovery[],
  storage?: SessionStorage,
) {
  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) return false;

  try {
    const normalized = normalizeRecoveries(recoveries);
    if (normalized.length === 0) {
      sessionStorage.removeItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY);
      return true;
    }
    sessionStorage.setItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY, JSON.stringify({
      version: BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_VERSION,
      recoveries: normalized,
    }));
    return true;
  } catch {
    return false;
  }
}

export function upsertBootstrapDispatchRecovery(
  recoveries: readonly BootstrapDispatchRecovery[],
  recovery: BootstrapDispatchRecovery,
) {
  return normalizeRecoveries([
    recovery,
    ...recoveries.filter((item) => item.project !== recovery.project),
  ]);
}

export function getBootstrapDispatchRecoveryPollingDeadline(
  recoveries: readonly Pick<BootstrapDispatchRecovery, 'recordedAt'>[],
) {
  if (recoveries.length === 0) return null;
  return Math.max(...recoveries.map((recovery) => recovery.recordedAt)) +
    BOOTSTRAP_DISPATCH_RECOVERY_POLL_WINDOW_MS;
}

function normalizeRecoveries(value: readonly unknown[]) {
  const normalized: BootstrapDispatchRecovery[] = [];
  const seenProjects = new Set<string>();
  for (const item of value.slice(0, MAX_STORED_RECOVERIES)) {
    if (!isBootstrapDispatchRecovery(item) || seenProjects.has(item.project)) continue;
    seenProjects.add(item.project);
    normalized.push({
      project: item.project,
      displayName: item.displayName,
      workflowRunId: item.workflowRunId,
      workflowUrl: item.workflowUrl,
      recordedAt: item.recordedAt,
    });
  }
  return normalized;
}

function isBootstrapDispatchRecovery(value: unknown): value is BootstrapDispatchRecovery {
  if (!isRecord(value)) return false;
  if (typeof value.project !== 'string' || !/^[a-z0-9-]+$/.test(value.project)) return false;
  if (
    typeof value.displayName !== 'string' ||
    value.displayName.length === 0 ||
    value.displayName.length > 200
  ) {
    return false;
  }
  if (
    typeof value.workflowRunId !== 'number' ||
    !Number.isSafeInteger(value.workflowRunId) ||
    value.workflowRunId <= 0 ||
    !isExactGitHubActionsRunUrl(value.workflowUrl, value.workflowRunId)
  ) {
    return false;
  }
  return Number.isSafeInteger(value.recordedAt) && Number(value.recordedAt) > 0;
}

function getSessionStorage(storage?: SessionStorage): SessionStorage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;

  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
