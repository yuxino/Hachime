import { describe, expect, it } from 'vitest';
import {
  BOOTSTRAP_DISPATCH_RECOVERY_POLL_WINDOW_MS,
  BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY,
  getBootstrapDispatchRecoveryPollingDeadline,
  loadBootstrapDispatchRecoveries,
  saveBootstrapDispatchRecoveries,
  upsertBootstrapDispatchRecovery,
} from './bootstrap-dispatch-recovery';

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

const recovery = {
  project: 'whale',
  displayName: 'Whale',
  workflowRunId: 991,
  workflowUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991',
  recordedAt: Date.parse('2026-08-26T08:00:00.000Z'),
} as const;

describe('bootstrap dispatch recovery persistence', () => {
  it('round-trips a safe recovery record for the current browser session', () => {
    const storage = new MemoryStorage();

    expect(saveBootstrapDispatchRecoveries([recovery], storage)).toBe(true);
    expect(loadBootstrapDispatchRecoveries(storage)).toEqual([recovery]);
  });

  it('keeps the newest dispatch for a project and rejects unsafe stored links', () => {
    const storage = new MemoryStorage();
    const newer = { ...recovery, workflowRunId: 992, workflowUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/992' };

    expect(upsertBootstrapDispatchRecovery([recovery], newer)).toEqual([newer]);

    storage.setItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY, JSON.stringify({
      version: 1,
      recoveries: [
        recovery,
        { ...recovery, project: 'unsafe', workflowUrl: 'https://evil.test/actions/runs/991' },
      ],
    }));
    expect(loadBootstrapDispatchRecoveries(storage)).toEqual([recovery]);
  });

  it('removes storage after the project is observed and no recovery remains', () => {
    const storage = new MemoryStorage();
    saveBootstrapDispatchRecoveries([recovery], storage);

    expect(saveBootstrapDispatchRecoveries([], storage)).toBe(true);
    expect(storage.getItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY)).toBeNull();
  });

  it('provides a finite polling deadline without extending it on each check', () => {
    expect(getBootstrapDispatchRecoveryPollingDeadline([])).toBeNull();
    expect(getBootstrapDispatchRecoveryPollingDeadline([recovery])).toBe(
      recovery.recordedAt + BOOTSTRAP_DISPATCH_RECOVERY_POLL_WINDOW_MS,
    );
    expect(getBootstrapDispatchRecoveryPollingDeadline([
      recovery,
      { recordedAt: recovery.recordedAt + 5_000 },
    ])).toBe(recovery.recordedAt + 5_000 + BOOTSTRAP_DISPATCH_RECOVERY_POLL_WINDOW_MS);
  });
});
