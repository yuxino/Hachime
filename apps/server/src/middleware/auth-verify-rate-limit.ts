import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { errorResponse } from '../utils/response';

const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 10;
const DEFAULT_MAX_KEYS = 10_000;
const OVERFLOW_KEY = '__auth_verify_overflow__';

type SlidingWindowDecision = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

type SlidingWindowOptions = {
  windowMs?: number;
  maxAttempts?: number;
  maxKeys?: number;
  now?: () => number;
};

export class InMemorySlidingWindowRateLimiter {
  private readonly windowMs: number;
  private readonly maxAttempts: number;
  private readonly maxKeys: number;
  private readonly now: () => number;
  private readonly attempts = new Map<string, number[]>();
  private operations = 0;

  constructor(options: SlidingWindowOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    this.now = options.now ?? Date.now;

    if (
      !Number.isSafeInteger(this.windowMs) ||
      this.windowMs <= 0 ||
      !Number.isSafeInteger(this.maxAttempts) ||
      this.maxAttempts <= 0 ||
      !Number.isSafeInteger(this.maxKeys) ||
      this.maxKeys <= 0
    ) {
      throw new Error('滑窗限流参数必须是正整数');
    }
  }

  consume(rawKey: string): SlidingWindowDecision {
    const now = this.now();
    this.operations += 1;
    if (this.operations % 256 === 0) {
      this.pruneExpiredBuckets(now);
    }

    let key = rawKey;
    if (!this.attempts.has(key) && this.attempts.size >= this.maxKeys) {
      // Keep memory and work per request bounded without evicting active limits. Periodic cleanup
      // above eventually reclaims expired keys; until then, new addresses share a fail-closed key.
      key = OVERFLOW_KEY;
    }

    const activeAttempts = this.prune(this.attempts.get(key) || [], now);
    if (activeAttempts.length >= this.maxAttempts) {
      this.attempts.set(key, activeAttempts);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((activeAttempts[0] + this.windowMs - now) / 1000),
        ),
      };
    }

    activeAttempts.push(now);
    this.attempts.set(key, activeAttempts);
    return {
      allowed: true,
      remaining: this.maxAttempts - activeAttempts.length,
      retryAfterSeconds: 0,
    };
  }

  private prune(timestamps: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    return timestamps.filter((timestamp) => timestamp > cutoff);
  }

  private pruneExpiredBuckets(now: number): void {
    for (const [key, timestamps] of this.attempts) {
      const activeAttempts = this.prune(timestamps, now);
      if (activeAttempts.length === 0) {
        this.attempts.delete(key);
      } else if (activeAttempts.length !== timestamps.length) {
        this.attempts.set(key, activeAttempts);
      }
    }
  }
}

function normalizeClientIp(req: Request): string {
  const value = String(req.ip || req.socket.remoteAddress || 'unknown').trim().toLowerCase();
  const normalized = value.startsWith('::ffff:') ? value.slice('::ffff:'.length) : value;
  return createHash('sha256').update(normalized).digest('base64url');
}

export function createAuthVerifyRateLimiter(
  options: SlidingWindowOptions = {},
): RequestHandler {
  const limiter = new InMemorySlidingWindowRateLimiter(options);

  return (req: Request, res: Response, next: NextFunction): void => {
    const decision = limiter.consume(normalizeClientIp(req));
    res.setHeader('RateLimit-Limit', String(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
    res.setHeader('RateLimit-Remaining', String(decision.remaining));

    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.status(429).json(errorResponse('口令验证请求过于频繁，请稍后再试', 429));
      return;
    }

    next();
  };
}

export const authVerifyRateLimiter = createAuthVerifyRateLimiter();
