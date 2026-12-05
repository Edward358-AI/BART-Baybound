import { existsSync } from "node:fs";
import path from "node:path";

import { isWritableDirectory } from "./stores/file-state";

export interface BackendConfig {
  port: number;
  bartApiKey: string;
  corsOrigin: boolean | string[];
  logDir: string | null;
  syncLogDir: string | null;
  stateDir: string | null;
  tripUpdatesUrl: string;
  alertsUrl: string;
  legacyApiBaseUrl: string;
  fastPollMs: number;
  slowPollMs: number;
  sessionTtlMs: number;
  pushEnabled: boolean;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string;
}

function tryLoadEnvFiles(): void {
  if (typeof process.loadEnvFile !== "function") {
    return;
  }
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
      } catch {
        // Ignore malformed or unreadable .env files; explicit env vars remain authoritative.
      }
      break;
    }
  }
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function resolveStateDir(env: NodeJS.ProcessEnv): string | null {
  const raw = env.STATE_DIR?.trim();
  if (raw?.toLowerCase() === "off") return null;
  if (raw) return path.resolve(raw);
  if (process.platform === "linux" && !env.VITEST && isWritableDirectory("/data")) {
    return "/data";
  }
  return null;
}

const HOSTED_ENV_VARS = [
  "NF_SERVICE_ID",
  "NORTHFLANK_SERVICE_ID",
  "KUBERNETES_SERVICE_HOST",
  "DYNO",
  "RENDER",
  "FLY_APP_NAME",
  "RAILWAY_ENVIRONMENT",
] as const;

function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

function isLocalOnlySyncLogEnv(env: NodeJS.ProcessEnv, corsOrigin: boolean | string[]): boolean {
  if (env.NODE_ENV?.trim().toLowerCase() === "production") return false;
  if (HOSTED_ENV_VARS.some((key) => Boolean(env[key]?.trim()))) return false;
  if (Array.isArray(corsOrigin) && corsOrigin.some((origin) => !isLoopbackOrigin(origin))) {
    return false;
  }
  return true;
}

function resolveSyncLogDir(
  env: NodeJS.ProcessEnv,
  logDir: string | null,
  corsOrigin: boolean | string[],
): string | null {
  if (!isLocalOnlySyncLogEnv(env, corsOrigin)) return null;
  const raw = env.SYNC_LOG_DIR?.trim();
  if (raw?.toLowerCase() === "off") return null;
  if (raw) return path.resolve(raw);
  if (!logDir || Boolean(env.VITEST)) return null;
  return path.join(logDir, "sync");
}

/** Load backend configuration from environment variables (and `.env` if present). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  if (env === process.env) {
    tryLoadEnvFiles();
  }

  const rawCors = env.CORS_ORIGIN?.trim();
  const corsOrigin = rawCors
    ? rawCors
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : true;

  const rawLogDir = env.RAW_LOG_DIR?.trim();
  const logDir = rawLogDir === "off" ? null : path.resolve(rawLogDir || "logs");

  return {
    port: parsePositiveInt(env.PORT, 4000),
    bartApiKey: env.BART_API_KEY?.trim() || "MW9S-E7SL-26DU-VV8V",
    corsOrigin,
    logDir,
    syncLogDir: resolveSyncLogDir(env, logDir, corsOrigin),
    stateDir: resolveStateDir(env),
    tripUpdatesUrl:
      env.BART_TRIP_UPDATES_URL?.trim() || "https://api.bart.gov/gtfsrt/tripupdate.aspx",
    alertsUrl: env.BART_ALERTS_URL?.trim() || "https://api.bart.gov/gtfsrt/alerts.aspx",
    legacyApiBaseUrl: env.BART_LEGACY_API_URL?.trim() || "https://api.bart.gov/api",
    fastPollMs: parsePositiveInt(env.FAST_POLL_MS, 10_000),
    slowPollMs: parsePositiveInt(env.SLOW_POLL_MS, 60_000),
    sessionTtlMs: parsePositiveInt(env.SESSION_TTL_MS, 4 * 3600 * 1000),
    pushEnabled: env.WEB_PUSH_ENABLED?.trim().toLowerCase() !== "false",
    vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() || null,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY?.trim() || null,
    vapidSubject: env.VAPID_SUBJECT?.trim() || "https://tidebound.org",
  };
}
