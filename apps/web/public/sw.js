/* global AbortController, Response, URL, caches, clearTimeout, fetch, self, setTimeout */
const swUrl = new URL(self.location.href);
const VERSION = swUrl.searchParams.get("v") || "v1";
const IS_DEV = swUrl.searchParams.get("dev") === "1";
const CACHE_PREFIX = "tidebound-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const NETWORK_TIMEOUT_MS = 3000;

const PRECACHE_URLS = [
  "/",
  "/departures",
  "/map",
  "/plan",
  "/alerts",
  "/stations",
  "/sync",
  "/settings",
  "/privacy",
  "/terms",
  "/map/maplibre-gl-worker.mjs",
  "/map/fonts/Manrope-Medium.ttf",
  "/map/fonts/Manrope-SemiBold.ttf",
];

function isCacheFirstAsset(pathname) {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname === "/map/maplibre-gl-worker.mjs" ||
    pathname.startsWith("/map/fonts/") ||
    pathname.startsWith("/manifest-icon/") ||
    pathname === "/icon.svg" ||
    pathname === "/apple-icon" ||
    pathname === "/manifest.webmanifest"
  );
}

function isIgnoredRequest(request, url) {
  if (request.method !== "GET") return true;
  if (url.origin !== self.location.origin) return true;
  if (request.headers.has("range")) return true;
  if (url.pathname.endsWith(".pmtiles")) return true;
  if (
    url.pathname === "/sw.js" ||
    url.pathname.startsWith("/_vercel/") ||
    url.pathname.startsWith("/v1/") ||
    url.pathname.startsWith("/socket.io") ||
    url.pathname === "/health"
  ) {
    return true;
  }
  return false;
}

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;

  const res = await fetch(request);
  if (res.ok && res.status === 200) {
    await cache.put(request, res.clone());
  }
  return res;
}

async function networkFirstWithCache(request, cacheKey, fallbackToError) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
    if (res.ok && res.status === 200) {
      await cache.put(cacheKey, res.clone());
    }
    return res;
  } catch {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    return fallbackToError ? Response.error() : new Response("Offline", { status: 503 });
  }
}

function extractNextStaticUrls(html) {
  const urls = new Set();
  const matches = html.match(/\/_next\/static\/[^"'\s<>\\]+\.(?:js|css|woff2)/g);
  if (!matches) return urls;
  for (const path of matches) urls.add(path);
  return urls;
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  if (IS_DEV) return;
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const staticAssets = new Set();
      await Promise.allSettled(
        PRECACHE_URLS.map(async (path) => {
          const res = await fetch(path);
          if (!res.ok || res.status !== 200) return;
          const contentType = res.headers?.get("content-type") || "";
          if (contentType.includes("text/html")) {
            const html = await res.clone().text();
            for (const assetUrl of extractNextStaticUrls(html)) {
              staticAssets.add(assetUrl);
            }
          }
          await cache.put(new URL(path, self.location.origin).href, res);
        }),
      );
      await Promise.allSettled(
        [...staticAssets].map(async (assetPath) => {
          const key = new URL(assetPath, self.location.origin).href;
          if (await cache.match(key)) return;
          const res = await fetch(assetPath);
          if (res.ok && res.status === 200) {
            await cache.put(key, res);
          }
        }),
      );
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && (IS_DEV || k !== CACHE_NAME))
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (IS_DEV) return;
  const { request } = event;
  const url = new URL(request.url);
  if (isIgnoredRequest(request, url)) return;

  if (isCacheFirstAsset(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (request.mode === "navigate") {
    const pageKey = new URL(url.pathname, self.location.origin).href;
    event.respondWith(networkFirstWithCache(request, pageKey, true));
    return;
  }

  if (request.headers.get("rsc") === "1" && request.headers.get("next-router-prefetch") !== "1") {
    const rscKey = new URL(`/__sw_rsc__${url.pathname}`, self.location.origin).href;
    event.respondWith(networkFirstWithCache(request, rscKey, true));
  }
});

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      try {
        payload = { body: event.data.text() };
      } catch {
        payload = {};
      }
    }
  }

  const title = typeof payload.title === "string" && payload.title ? payload.title : "Tidebound";
  const body = typeof payload.body === "string" ? payload.body : "";
  const url = typeof payload.url === "string" && payload.url ? payload.url : "/";
  const tag = typeof payload.tag === "string" && payload.tag ? payload.tag : "tidebound-push";
  const kind = payload.kind;

  const badgePromise =
    (kind === "stop-alarm" || kind === "sync") &&
    self.navigator &&
    typeof self.navigator.setAppBadge === "function"
      ? Promise.resolve(self.navigator.setAppBadge(1)).catch(() => {})
      : Promise.resolve();

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        icon: "/manifest-icon/192",
        badge: "/manifest-icon/192",
        tag,
        renotify: true,
        requireInteraction: kind === "stop-alarm",
        data: { url },
      }),
      badgePromise,
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl =
    event.notification.data && typeof event.notification.data.url === "string"
      ? event.notification.data.url
      : "/";

  let targetUrl = `${self.location.origin}/`;
  try {
    const resolved = new URL(rawUrl, self.location.origin);
    if (resolved.origin === self.location.origin) {
      targetUrl = resolved.href;
    }
  } catch {
    // Keep safe root URL fallback.
  }

  const clearBadgePromise =
    self.navigator && typeof self.navigator.clearAppBadge === "function"
      ? Promise.resolve(self.navigator.clearAppBadge()).catch(() => {})
      : Promise.resolve();

  event.waitUntil(
    Promise.all([
      clearBadgePromise,
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then(async (clientList) => {
          for (const client of clientList) {
            if (typeof client.url === "string" && client.url.startsWith(self.location.origin)) {
              if (client.url !== targetUrl && typeof client.navigate === "function") {
                await client.navigate(targetUrl).catch(() => {});
              }
              if (typeof client.focus === "function") {
                return client.focus();
              }
            }
          }
          if (typeof self.clients.openWindow === "function") {
            return self.clients.openWindow(targetUrl);
          }
          return undefined;
        }),
    ]),
  );
});
