/**
 * Distributed rate limiting (Redis), with an in-memory insurance limiter if Redis is unavailable.
 * Limits are injected so tests can tune them; production values live in DEFAULT_RATE_LIMITS.
 */
import type { NextFunction, Request, Response } from "express";
import type { Redis } from "ioredis";
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible";
import { Errors } from "../../shared/errors/app-error.js";

export interface RateLimitRule {
  points: number;
  durationSeconds: number;
}

export interface RateLimitConfig {
  loginPerIp: RateLimitRule;
  loginPerEmail: RateLimitRule;
  guestJoinPerIp: RateLimitRule;
  guestOrderPerSession: RateLimitRule;
  /** 呼び出し (call staff) from a table: one tap per guest device per window. */
  guestStaffCallPerSession: RateLimitRule;
  /** Cloud printers polling for jobs (every few seconds each), per printer token. */
  printerPollPerToken: RateLimitRule;
  publicReadPerIp: RateLimitRule;
  staffMutationPerSession: RateLimitRule;
  onlineOrderPerIp: RateLimitRule;
  onlineOrderPerPhone: RateLimitRule;
  onlineQuotePerIp: RateLimitRule;
  onlineTrackingPerIp: RateLimitRule;
  menuImageUploadPerSession: RateLimitRule;
  mediaReadPerIp: RateLimitRule;
  platformLoginPerIp: RateLimitRule;
  platformLoginPerEmail: RateLimitRule;
  platformMfaPerSession: RateLimitRule;
  platformSetupPerIp: RateLimitRule;
  platformMutationPerSession: RateLimitRule;
  invitationPerIp: RateLimitRule;
  passwordResetPerIp: RateLimitRule;
  resetLinkIssuePerUser: RateLimitRule;
  /** Password re-entry for sensitive restaurant actions (reopening a closed business day), per person. */
  reauthPerUser: RateLimitRule;
  /** Manual / test cash drawer openings, per terminal. */
  drawerOpenPerTerminal: RateLimitRule;
}

export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  loginPerIp: { points: 20, durationSeconds: 600 },
  loginPerEmail: { points: 5, durationSeconds: 300 },
  guestJoinPerIp: { points: 10, durationSeconds: 600 },
  guestOrderPerSession: { points: 10, durationSeconds: 60 },
  guestStaffCallPerSession: { points: 1, durationSeconds: 30 },
  printerPollPerToken: { points: 240, durationSeconds: 60 },
  publicReadPerIp: { points: 300, durationSeconds: 60 },
  staffMutationPerSession: { points: 120, durationSeconds: 60 },
  // Online ordering anti-spam (public, unauthenticated). Phone keys are hashed before use.
  onlineOrderPerIp: { points: 10, durationSeconds: 600 },
  onlineOrderPerPhone: { points: 5, durationSeconds: 3600 },
  onlineQuotePerIp: { points: 60, durationSeconds: 60 },
  onlineTrackingPerIp: { points: 120, durationSeconds: 60 },
  // Menu photos: uploads are CPU-heavy (re-encoding); reads are many small thumbnails per menu page, often from
  // many guests behind one shop Wi-Fi address, and are normally absorbed by browser/CDN caches (immutable URLs).
  menuImageUploadPerSession: { points: 30, durationSeconds: 600 },
  mediaReadPerIp: { points: 1200, durationSeconds: 60 },
  // Platform administration: few operators, so tight limits; account lockout is a separate, stricter control.
  platformLoginPerIp: { points: 20, durationSeconds: 600 },
  platformLoginPerEmail: { points: 5, durationSeconds: 300 },
  platformMfaPerSession: { points: 5, durationSeconds: 300 },
  platformSetupPerIp: { points: 10, durationSeconds: 600 },
  platformMutationPerSession: { points: 60, durationSeconds: 60 },
  // Restaurant one-time links (activation / password reset): lookups and redemptions per client IP.
  invitationPerIp: { points: 30, durationSeconds: 600 },
  passwordResetPerIp: { points: 30, durationSeconds: 600 },
  resetLinkIssuePerUser: { points: 5, durationSeconds: 3600 },
  reauthPerUser: { points: 5, durationSeconds: 300 },
  drawerOpenPerTerminal: { points: 6, durationSeconds: 60 },
};

export type Limiter = (key: string) => Promise<void>;
export type RateLimiters = Record<keyof RateLimitConfig, Limiter>;

export function createRateLimiters(
  redis: Redis,
  config: RateLimitConfig,
  prefix = "rl",
): RateLimiters {
  const make = (name: keyof RateLimitConfig): Limiter => {
    const rule = config[name];
    const limiter = new RateLimiterRedis({
      storeClient: redis,
      keyPrefix: `${prefix}:${name}`,
      points: rule.points,
      duration: rule.durationSeconds,
      // While Redis is not connected, go straight to the in-memory insurance limiter instead of queueing the command
      // behind reconnect attempts: requests stay fast AND limited (per replica). Limits are never skipped.
      rejectIfRedisNotReady: true,
      insuranceLimiter: new RateLimiterMemory({
        points: rule.points,
        duration: rule.durationSeconds,
      }),
    });
    return async (key: string) => {
      try {
        await limiter.consume(key);
      } catch (err) {
        if (err instanceof RateLimiterRes)
          throw Errors.rateLimited(Math.ceil(err.msBeforeNext / 1000));
        throw err;
      }
    };
  };
  return {
    loginPerIp: make("loginPerIp"),
    loginPerEmail: make("loginPerEmail"),
    guestJoinPerIp: make("guestJoinPerIp"),
    guestOrderPerSession: make("guestOrderPerSession"),
    guestStaffCallPerSession: make("guestStaffCallPerSession"),
    printerPollPerToken: make("printerPollPerToken"),
    publicReadPerIp: make("publicReadPerIp"),
    staffMutationPerSession: make("staffMutationPerSession"),
    onlineOrderPerIp: make("onlineOrderPerIp"),
    onlineOrderPerPhone: make("onlineOrderPerPhone"),
    onlineQuotePerIp: make("onlineQuotePerIp"),
    onlineTrackingPerIp: make("onlineTrackingPerIp"),
    menuImageUploadPerSession: make("menuImageUploadPerSession"),
    mediaReadPerIp: make("mediaReadPerIp"),
    platformLoginPerIp: make("platformLoginPerIp"),
    platformLoginPerEmail: make("platformLoginPerEmail"),
    platformMfaPerSession: make("platformMfaPerSession"),
    platformSetupPerIp: make("platformSetupPerIp"),
    platformMutationPerSession: make("platformMutationPerSession"),
    invitationPerIp: make("invitationPerIp"),
    passwordResetPerIp: make("passwordResetPerIp"),
    resetLinkIssuePerUser: make("resetLinkIssuePerUser"),
    drawerOpenPerTerminal: make("drawerOpenPerTerminal"),
    reauthPerUser: make("reauthPerUser"),
  };
}

export function limitByIp(limiter: Limiter) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    await limiter(req.ip ?? "unknown");
    next();
  };
}

/** Process-local limiters (the provisioning CLI: one operator, one process, no Redis needed). */
export function createMemoryRateLimiters(config: RateLimitConfig): RateLimiters {
  const entries = (Object.keys(config) as (keyof RateLimitConfig)[]).map((name) => {
    const rule = config[name];
    const limiter = new RateLimiterMemory({ points: rule.points, duration: rule.durationSeconds });
    const fn: Limiter = async (key: string) => {
      try {
        await limiter.consume(key);
      } catch (err) {
        if (err instanceof RateLimiterRes)
          throw Errors.rateLimited(Math.ceil(err.msBeforeNext / 1000));
        throw err;
      }
    };
    return [name, fn] as const;
  });
  return Object.fromEntries(entries) as RateLimiters;
}
