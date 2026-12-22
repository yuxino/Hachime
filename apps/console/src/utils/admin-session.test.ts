import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_SESSION_INVALIDATED_EVENT,
  ADMIN_TOKEN_STORAGE_KEY,
  clearAdminToken,
  getAdminToken,
  invalidateAdminSession,
  saveAdminToken,
} from './admin-session';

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

describe('admin session', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stores a normalized token only in sessionStorage', () => {
    const sessionStorage = new MemoryStorage();
    const localStorage = new MemoryStorage();
    vi.stubGlobal('window', {
      sessionStorage,
      localStorage,
      dispatchEvent: vi.fn(),
    });

    expect(saveAdminToken('  session-secret  ')).toBe(true);
    expect(getAdminToken()).toBe('session-secret');
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('session-secret');
    expect(localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('does not save a blank token and removes an existing value', () => {
    const storage = new MemoryStorage();
    storage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'old-token');

    expect(saveAdminToken('   ', storage)).toBe(false);
    expect(getAdminToken(storage)).toBeNull();
  });

  it('clears the token and announces invalidation', () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    saveAdminToken('session-secret');

    invalidateAdminSession();

    expect(getAdminToken()).toBeNull();
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
      type: ADMIN_SESSION_INVALIDATED_EVENT,
    });
  });

  it('can clear the current token without announcing invalidation', () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    saveAdminToken('session-secret');

    expect(clearAdminToken('session-secret')).toBe(true);
    expect(getAdminToken()).toBeNull();
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('does not let an old request invalidate a newer token', () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    saveAdminToken('new-token');

    expect(invalidateAdminSession('old-token')).toBe(false);
    expect(getAdminToken()).toBe('new-token');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('does not let an anonymous request invalidate a newly created session', () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    saveAdminToken('new-token');

    expect(invalidateAdminSession(null)).toBe(false);
    expect(getAdminToken()).toBe('new-token');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});
