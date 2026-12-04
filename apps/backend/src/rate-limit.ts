import type { Request } from "express";

export interface SlidingWindowOptions {
  maxRequests: number;
  windowMs: number;
  maxKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

/**
 * Bounded in-memory sliding-window rate limiter (zero PII persisted).
 * Evicts expired keys and oldest entries when the tracked key count exceeds `maxKeys`.
 */
export class SlidingWindowLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: SlidingWindowOptions) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 5_000;
  }

  consume(key: string, now: number): RateLimitResult {
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(key);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      // Refresh insertion order so hot abusive keys stay tracked under cap eviction.
      this.hits.delete(key);
      this.hits.set(key, active);
      const retryAfterSec = Math.max(1, Math.ceil((active[0]! + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    active.push(now);
    this.hits.delete(key);
    this.hits.set(key, active);

    if (this.hits.size > this.maxKeys) {
      this.prune(now);
      while (this.hits.size > this.maxKeys) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey === undefined) break;
        this.hits.delete(oldestKey);
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  delete(key: string): void {
    this.hits.delete(key);
  }

  prune(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.hits.delete(key);
      } else if (active.length !== timestamps.length) {
        this.hits.set(key, active);
      }
    }
  }
}

export function getClientIp(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || "unknown";
  return raw.trim().toLowerCase() || "unknown";
}
