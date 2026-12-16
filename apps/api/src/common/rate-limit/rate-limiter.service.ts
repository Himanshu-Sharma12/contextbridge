import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_ENV, type AppEnv } from '../../config/tokens';

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  /** True only for the first request that crosses the limit in a window (used to log once). */
  justExceeded: boolean;
}

export class RateLimitExceededException extends HttpException {
  constructor(public readonly retryAfterSeconds: number) {
    super(
      {
        code: 'RATE_LIMITED',
        message: `Too many requests. Please retry in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}.`,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

interface Bucket {
  count: number;
  resetAt: number;
}

const SWEEP_EVERY_N_CALLS = 500;
const MAX_TRACKED_KEYS = 20_000;

/**
 * In-memory fixed-window rate limiter. It is intentionally dependency-free: ContextBridge is a
 * single-process, local-first application. A multi-instance deployment must replace the bucket
 * store with a shared one (for example Redis) behind this same interface.
 */
@Injectable()
export class RateLimiterService {
  private readonly buckets = new Map<string, Bucket>();
  private callsSinceSweep = 0;

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  get enabled(): boolean {
    return this.env.RATE_LIMIT_ENABLED;
  }

  consume(key: string, limit: number, windowMs: number, now: number = Date.now()): RateLimitDecision {
    if (!this.enabled) {
      return { allowed: true, limit, remaining: limit, retryAfterSeconds: 0, justExceeded: false };
    }

    this.sweepIfNeeded(now);

    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;

    const allowed = bucket.count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      justExceeded: bucket.count === limit + 1,
    };
  }

  /** Consumes one unit and throws a 429 when the limit is exceeded. */
  assertWithin(key: string, limit: number, windowMs: number): void {
    const decision = this.consume(key, limit, windowMs);
    if (!decision.allowed) {
      throw new RateLimitExceededException(decision.retryAfterSeconds);
    }
  }

  /** Test helper: forget all counters. */
  reset(): void {
    this.buckets.clear();
  }

  private sweepIfNeeded(now: number): void {
    this.callsSinceSweep += 1;
    if (this.callsSinceSweep < SWEEP_EVERY_N_CALLS && this.buckets.size < MAX_TRACKED_KEYS) return;
    this.callsSinceSweep = 0;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    if (this.buckets.size >= MAX_TRACKED_KEYS) {
      // Under a key-flooding attack, shed the oldest entries rather than growing without bound.
      let toDrop = Math.ceil(this.buckets.size / 4);
      for (const key of this.buckets.keys()) {
        if (toDrop-- <= 0) break;
        this.buckets.delete(key);
      }
    }
  }
}
