export const ADMIN_TOKEN_STORAGE_KEY = 'mofu.admin-token';
export const ADMIN_SESSION_INVALIDATED_EVENT = 'mofu:admin-session-invalidated';
export const ADMIN_ACCESS_FORBIDDEN_EVENT = 'mofu:admin-access-forbidden';
let sessionGeneration = 0;

export function getAdminSessionGeneration() {
  return sessionGeneration;
}

export function discardPendingAdminResponses() {
  sessionGeneration += 1;
}

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getSessionStorage(storage?: SessionStorage): SessionStorage | null {
  if (storage) {
    return storage;
  }

  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function getAdminToken(storage?: SessionStorage) {
  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) {
    return null;
  }

  try {
    return sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function saveAdminToken(token: string, storage?: SessionStorage) {
  sessionGeneration += 1;
  const normalizedToken = token.trim();
  const sessionStorage = getSessionStorage(storage);

  if (!normalizedToken || !sessionStorage) {
    if (sessionStorage) {
      try {
        sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
      } catch {
        // A blocked storage API should behave like an unavailable session.
      }
    }
    return false;
  }

  try {
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, normalizedToken);
    return true;
  } catch {
    return false;
  }
}

export function clearAdminToken(expectedToken?: string | null, storage?: SessionStorage) {
  if (expectedToken !== undefined && getAdminToken(storage) !== expectedToken) {
    return false;
  }

  sessionGeneration += 1;

  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) {
    return true;
  }

  try {
    sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
  } catch {
    // Callers still update their in-memory access state when storage is unavailable.
  }

  return true;
}

export function invalidateAdminSession(expectedToken?: string | null, storage?: SessionStorage) {
  if (!clearAdminToken(expectedToken, storage)) {
    return false;
  }

  if (typeof window !== 'undefined') {
    // A 401 from an installation with auth disabled needs a fresh mode
    // check. An explicit lock or a rejected key can go straight to unlock.
    const reason = expectedToken === undefined ? 'lock' : expectedToken === null ? 'anonymous' : 'expired';
    window.dispatchEvent(new CustomEvent(ADMIN_SESSION_INVALIDATED_EVENT, { detail: reason }));
  }

  return true;
}

// The browser rejects some pasted characters before it can send an HTTP request.
export function canSendAccessKey(value: string) {
  try {
    new Headers({ Authorization: `Bearer ${value}` });
    return true;
  } catch {
    return false;
  }
}
