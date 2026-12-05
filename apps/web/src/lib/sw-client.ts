const SW_CACHE_PREFIX = "tidebound-";

export interface ServiceWorkerRegistrationLike {
  installing?: { scriptURL?: string } | null;
  waiting?: { scriptURL?: string } | null;
  active?: { scriptURL?: string } | null;
  update?: () => Promise<unknown>;
}

export interface ServiceWorkerContainerLike {
  getRegistration?: (scope?: string) => Promise<ServiceWorkerRegistrationLike | undefined>;
  register?: (scriptURL: string, options?: RegistrationOptions) => Promise<unknown>;
}

export interface CacheStorageLike {
  keys: () => Promise<string[]>;
  delete: (cacheName: string) => Promise<boolean>;
}

export interface SwEnvOptions {
  isProd?: boolean;
  enableDevSw?: boolean;
  version?: string;
}

function resolveSwEnv(opts?: SwEnvOptions) {
  const isProd = opts?.isProd ?? process.env.NODE_ENV === "production";
  const enableDevSw = opts?.enableDevSw ?? process.env.NEXT_PUBLIC_ENABLE_DEV_SW === "1";
  const version = opts?.version ?? (process.env.NEXT_PUBLIC_SW_VERSION || "v3");
  return { isProd, enableDevSw, version };
}

/**
 * In `next dev`, attach `&dev=1` unless dev SW caching is explicitly enabled so `sw.js`
 * never caches `/_next/static/*` or pages cache-first across HMR edits.
 */
export function buildServiceWorkerUrl(opts?: SwEnvOptions): string {
  const { isProd, enableDevSw, version } = resolveSwEnv(opts);
  if (!isProd && !enableDevSw) {
    return "/sw.js?v=dev&dev=1";
  }
  return `/sw.js?v=${encodeURIComponent(version)}`;
}

function registrationNeedsDevUpgrade(reg: ServiceWorkerRegistrationLike): boolean {
  const scriptUrl =
    reg.installing?.scriptURL ?? reg.waiting?.scriptURL ?? reg.active?.scriptURL ?? "";
  if (!scriptUrl) return false;
  try {
    return new URL(scriptUrl).searchParams.get("dev") !== "1";
  } catch {
    return !scriptUrl.includes("dev=1");
  }
}

/**
 * If an older caching SW was already registered in dev (e.g., after enabling Background
 * Alerts on a Home Screen PWA), upgrade it in place to `dev=1` without unregistering so
 * active Web Push subscriptions stay intact.
 */
export async function ensureDevServiceWorkerNoCache(
  opts?: SwEnvOptions & { swContainer?: ServiceWorkerContainerLike },
): Promise<boolean> {
  const { isProd, enableDevSw } = resolveSwEnv(opts);
  if (isProd || enableDevSw) return false;

  const sw =
    opts?.swContainer ??
    (typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? navigator.serviceWorker
      : undefined);
  if (!sw?.getRegistration || !sw.register) return false;

  try {
    const reg = await sw.getRegistration("/");
    if (!reg || !registrationNeedsDevUpgrade(reg)) return false;
    await sw.register(buildServiceWorkerUrl(opts), { scope: "/" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Clear Tidebound's app/asset caches (`tidebound-*`) and check for an updated SW while
 * preserving `offline-map-v1`, saved stations, alarms, sync sessions, and settings.
 */
export async function clearAppCaches(
  opts?: SwEnvOptions & {
    cachesApi?: CacheStorageLike;
    swContainer?: ServiceWorkerContainerLike;
  },
): Promise<{ clearedCaches: number; updatedSw: boolean }> {
  let clearedCaches = 0;
  const cachesApi = opts?.cachesApi ?? (typeof caches !== "undefined" ? caches : undefined);
  if (cachesApi) {
    try {
      const keys = await cachesApi.keys();
      const targets = keys.filter((k) => k.startsWith(SW_CACHE_PREFIX));
      const results = await Promise.all(targets.map((k) => cachesApi.delete(k)));
      clearedCaches = results.filter(Boolean).length;
    } catch {
      // Ignore CacheStorage access errors and still proceed with reload.
    }
  }

  let updatedSw = false;
  const sw =
    opts?.swContainer ??
    (typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? navigator.serviceWorker
      : undefined);
  if (sw?.getRegistration) {
    try {
      const reg = await sw.getRegistration("/");
      if (reg) {
        const { isProd, enableDevSw } = resolveSwEnv(opts);
        if (!isProd && !enableDevSw && registrationNeedsDevUpgrade(reg) && sw.register) {
          await sw.register(buildServiceWorkerUrl(opts), { scope: "/" });
          updatedSw = true;
        } else if (reg.update) {
          await reg.update();
          updatedSw = true;
        }
      }
    } catch {
      // Ignore SW update errors cleanly.
    }
  }

  return { clearedCaches, updatedSw };
}
