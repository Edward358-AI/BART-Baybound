/* global AbortController, Blob, BroadcastChannel, Response, URL, caches, clearTimeout, fetch, self, setTimeout */
const swUrl = new URL(self.location.href);
const VERSION = swUrl.searchParams.get("v") || "v1";
const IS_DEV = swUrl.searchParams.get("dev") === "1";
const CACHE_PREFIX = "tidebound-";
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const NETWORK_TIMEOUT_MS = 3000;
const OFFLINE_MAP_CACHE_NAME = "offline-map-v1";
const OFFLINE_MAP_PARTS_CACHE_NAME = "offline-map-parts-v1";
const OFFLINE_MAP_CACHE_KEY = "/offline/bay-area-offline.pmtiles";
const OFFLINE_MAP_PARTS_META_KEY = "/offline/__parts_meta__";
const OFFLINE_MAP_PART_KEY_PREFIX = "/offline/__part__/";
const OFFLINE_MAP_BG_FETCH_ID = "tidebound-offline-map-v1";
const OFFLINE_MAP_CHANNEL = "tidebound-offline-map";
const OFFLINE_MAP_CHUNK_BYTES = 4 * 1024 * 1024;
const OFFLINE_MAP_PART_TTL_MS = 24 * 60 * 60 * 1000;
const OFFLINE_MAP_RETRY_DELAYS_MS = [1000, 2000, 4000];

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

let activeSwDownload = null;

async function broadcastOfflineMapState(state) {
  const payload = { type: "OFFLINE_MAP_STATE", ...state };
  if (typeof BroadcastChannel === "function") {
    try {
      const channel = new BroadcastChannel(OFFLINE_MAP_CHANNEL);
      channel.postMessage(payload);
      channel.close();
    } catch {
      // Ignore BroadcastChannel unavailability.
    }
  }
  try {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientList) {
      if (typeof client.postMessage === "function") {
        client.postMessage(payload);
      }
    }
  } catch {
    // Ignore client messaging failures.
  }
}

async function openOrFocusSettingsUrl() {
  const targetUrl = `${self.location.origin}/settings#settings-offline-heading`;
  const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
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
}

function parseContentRangeTotal(headerValue) {
  if (typeof headerValue !== "string") return 0;
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(headerValue.trim());
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function isValidPmtilesBlob(blob, expectedBytes) {
  if (!blob || blob.size < 127) return false;
  if (expectedBytes > 0 && blob.size !== expectedBytes) return false;
  try {
    const headerBuf = await blob.slice(0, 8).arrayBuffer();
    const bytes = new Uint8Array(headerBuf);
    if (
      bytes.byteLength < 8 ||
      bytes[0] !== 0x50 ||
      bytes[1] !== 0x4d ||
      bytes[2] !== 0x54 ||
      bytes[3] !== 0x69 ||
      bytes[4] !== 0x6c ||
      bytes[5] !== 0x65 ||
      bytes[6] !== 0x73 ||
      (bytes[7] !== 2 && bytes[7] !== 3)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function commitOfflineMapBlob(blob, expectedBytes) {
  const valid = await isValidPmtilesBlob(blob, expectedBytes);
  if (!valid) {
    throw new Error("Downloaded map archive was incomplete or invalid.");
  }
  const cache = await caches.open(OFFLINE_MAP_CACHE_NAME);
  await cache.put(
    OFFLINE_MAP_CACHE_KEY,
    new Response(blob, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(blob.size),
      },
    }),
  );
  await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
}

function isAbortError(err) {
  return Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError");
}

function waitAbortable(ms, signal) {
  if (signal.aborted) {
    return Promise.reject(new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      reject(abortErr);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithRetry(url, init, signal) {
  let lastErr;
  for (let attempt = 0; attempt <= OFFLINE_MAP_RETRY_DELAYS_MS.length; attempt += 1) {
    if (signal.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    try {
      const res = await fetch(url, { ...init, signal });
      if (res.status >= 500 && res.status < 600 && attempt < OFFLINE_MAP_RETRY_DELAYS_MS.length) {
        await waitAbortable(OFFLINE_MAP_RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
      return res;
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      lastErr = err;
      if (attempt < OFFLINE_MAP_RETRY_DELAYS_MS.length) {
        await waitAbortable(OFFLINE_MAP_RETRY_DELAYS_MS[attempt], signal);
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Network error while downloading offline map.");
}

async function readResponseBlobWithProgress(res, onChunkProgress) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const blob = await res.blob();
    onChunkProgress(blob.size);
    return blob;
  }
  const reader = res.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      parts.push(value);
      loaded += value.byteLength;
      onChunkProgress(loaded);
    }
  }
  return new Blob(parts, { type: "application/octet-stream" });
}

function makePct(loaded, total) {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((loaded / total) * 100)));
}

async function runSwOfflineMapDownload(url, expectedBytes, resume) {
  const abortController = new AbortController();
  const initialState = {
    phase: "downloading",
    loadedBytes: 0,
    totalBytes: expectedBytes,
    pct: 0,
    mode: "sw",
    error: null,
  };
  const job = { abortController, state: initialState };
  activeSwDownload = job;

  const updateJobState = async (nextState, forceBroadcast) => {
    if (activeSwDownload !== job) return;
    job.state = nextState;
    if (forceBroadcast) {
      await broadcastOfflineMapState(nextState);
    }
  };

  let lastProgressEmitAt = 0;
  const emitThrottledProgress = (loaded, total) => {
    const now = Date.now();
    const state = {
      phase: "downloading",
      loadedBytes: loaded,
      totalBytes: total,
      pct: makePct(loaded, total),
      mode: "sw",
      error: null,
    };
    job.state = state;
    if (now - lastProgressEmitAt >= 200) {
      lastProgressEmitAt = now;
      void broadcastOfflineMapState(state);
    }
  };

  let offset = 0;
  let totalBytes = expectedBytes;
  let etag = null;
  let lastModified = null;
  let chunkCount = 0;
  let restartedAfterEtagMismatch = false;

  try {
    const partsCache = await caches.open(OFFLINE_MAP_PARTS_CACHE_NAME);

    if (resume) {
      try {
        const metaRes = await partsCache.match(OFFLINE_MAP_PARTS_META_KEY);
        if (metaRes) {
          const meta = await (typeof metaRes.clone === "function" ? metaRes.clone() : metaRes).json();
          const isFresh =
            meta &&
            typeof meta.updatedAt === "number" &&
            Date.now() - meta.updatedAt <= OFFLINE_MAP_PART_TTL_MS;
          if (isFresh && meta.url === url && typeof meta.chunkCount === "number" && meta.chunkCount > 0) {
            let validCount = 0;
            let loadedFromParts = 0;
            for (let i = 0; i < meta.chunkCount; i += 1) {
              const partRes = await partsCache.match(`${OFFLINE_MAP_PART_KEY_PREFIX}${i}`);
              if (!partRes) break;
              const partLen = Number(partRes.headers?.get("content-length"));
              const partSize =
                Number.isFinite(partLen) && partLen > 0
                  ? partLen
                  : (await (typeof partRes.clone === "function" ? partRes.clone() : partRes).blob()).size;
              if (partSize <= 0) break;
              loadedFromParts += partSize;
              validCount += 1;
            }
            if (validCount > 0) {
              offset = loadedFromParts;
              chunkCount = validCount;
              totalBytes =
                typeof meta.totalBytes === "number" && meta.totalBytes > 0 ? meta.totalBytes : totalBytes;
              etag = typeof meta.etag === "string" ? meta.etag : null;
              lastModified = typeof meta.lastModified === "string" ? meta.lastModified : null;
            }
          }
        }
      } catch {
        offset = 0;
        chunkCount = 0;
      }
    } else {
      await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
    }

    await updateJobState(
      {
        phase: "downloading",
        loadedBytes: offset,
        totalBytes,
        pct: makePct(offset, totalBytes),
        mode: "sw",
        error: null,
      },
      true,
    );

    const activePartsCache = await caches.open(OFFLINE_MAP_PARTS_CACHE_NAME);
    const writeMeta = async () => {
      await activePartsCache.put(
        OFFLINE_MAP_PARTS_META_KEY,
        new Response(
          JSON.stringify({
            url,
            totalBytes,
            etag,
            lastModified,
            chunkCount,
            loadedBytes: offset,
            updatedAt: Date.now(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    for (;;) {
      const rangeEnd = offset + OFFLINE_MAP_CHUNK_BYTES - 1;
      const res = await fetchWithRetry(
        url,
        { headers: { range: `bytes=${offset}-${rangeEnd}` } },
        abortController.signal,
      );

      if (res.status === 416 && offset > 0) {
        totalBytes = offset;
        break;
      }

      if (!res.ok && res.status !== 206) {
        throw new Error(`Download failed (${res.status}).`);
      }

      const resEtag = res.headers?.get("etag") || null;
      const resLastMod = res.headers?.get("last-modified") || null;
      const versionChanged =
        offset > 0 &&
        ((etag && resEtag && resEtag !== etag) ||
          (!resEtag && lastModified && resLastMod && resLastMod !== lastModified));

      if (versionChanged && !restartedAfterEtagMismatch) {
        restartedAfterEtagMismatch = true;
        offset = 0;
        chunkCount = 0;
        etag = null;
        lastModified = null;
        const staleKeys = await activePartsCache.keys().catch(() => []);
        await Promise.all(staleKeys.map((k) => activePartsCache.delete(k)));
        await updateJobState(
          {
            phase: "downloading",
            loadedBytes: 0,
            totalBytes,
            pct: 0,
            mode: "sw",
            error: null,
          },
          true,
        );
        continue;
      }

      if (!etag && resEtag) etag = resEtag;
      if (!lastModified && resLastMod) lastModified = resLastMod;

      if (res.status === 200) {
        const headerLen = Number(res.headers?.get("content-length"));
        if (Number.isFinite(headerLen) && headerLen > 0) {
          totalBytes = headerLen;
        }
        const fullBlob = await readResponseBlobWithProgress(res, (chunkLoaded) => {
          emitThrottledProgress(chunkLoaded, Math.max(totalBytes, chunkLoaded));
        });
        totalBytes = fullBlob.size;
        await updateJobState(
          {
            phase: "saving",
            loadedBytes: fullBlob.size,
            totalBytes: fullBlob.size,
            pct: 100,
            mode: "sw",
            error: null,
          },
          true,
        );
        await commitOfflineMapBlob(fullBlob, headerLen > 0 ? headerLen : 0);
        if (activeSwDownload === job) activeSwDownload = null;
        await broadcastOfflineMapState({
          phase: "saved",
          bytes: fullBlob.size,
          backend: "cache",
          loadedBytes: fullBlob.size,
          totalBytes: fullBlob.size,
          pct: 100,
          mode: "sw",
          error: null,
        });
        return;
      }

      const rangeTotal = parseContentRangeTotal(res.headers?.get("content-range"));
      if (rangeTotal > 0) {
        totalBytes = rangeTotal;
      }

      const chunkBlob = await readResponseBlobWithProgress(res, (chunkLoaded) => {
        emitThrottledProgress(offset + chunkLoaded, Math.max(totalBytes, offset + chunkLoaded));
      });

      if (chunkBlob.size === 0) {
        break;
      }

      await activePartsCache.put(
        `${OFFLINE_MAP_PART_KEY_PREFIX}${chunkCount}`,
        new Response(chunkBlob, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(chunkBlob.size),
          },
        }),
      );
      chunkCount += 1;
      offset += chunkBlob.size;
      await writeMeta();
      await updateJobState(
        {
          phase: "downloading",
          loadedBytes: offset,
          totalBytes: Math.max(totalBytes, offset),
          pct: makePct(offset, Math.max(totalBytes, offset)),
          mode: "sw",
          error: null,
        },
        true,
      );

      if (rangeTotal > 0 && offset >= rangeTotal) {
        totalBytes = rangeTotal;
        break;
      }
      if (chunkBlob.size < OFFLINE_MAP_CHUNK_BYTES && rangeTotal === 0) {
        totalBytes = offset;
        break;
      }
    }

    await updateJobState(
      {
        phase: "saving",
        loadedBytes: offset,
        totalBytes: totalBytes || offset,
        pct: 100,
        mode: "sw",
        error: null,
      },
      true,
    );

    const orderedBlobs = [];
    for (let i = 0; i < chunkCount; i += 1) {
      const partRes = await activePartsCache.match(`${OFFLINE_MAP_PART_KEY_PREFIX}${i}`);
      if (!partRes) {
        throw new Error("Missing offline map chunk while finalizing.");
      }
      orderedBlobs.push(
        await (typeof partRes.clone === "function" ? partRes.clone() : partRes).blob(),
      );
    }
    const finalBlob = new Blob(orderedBlobs, { type: "application/octet-stream" });
    await commitOfflineMapBlob(finalBlob, totalBytes > 0 ? totalBytes : 0);
    if (activeSwDownload === job) activeSwDownload = null;
    await broadcastOfflineMapState({
      phase: "saved",
      bytes: finalBlob.size,
      backend: "cache",
      loadedBytes: finalBlob.size,
      totalBytes: finalBlob.size,
      pct: 100,
      mode: "sw",
      error: null,
    });
  } catch (err) {
    if (activeSwDownload === job) activeSwDownload = null;
    if (isAbortError(err) || abortController.signal.aborted) {
      await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
      await broadcastOfflineMapState({
        phase: "idle",
        loadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        mode: null,
        error: null,
      });
      return;
    }
    const message = err instanceof Error ? err.message : "Could not save offline map.";
    if (offset > 0) {
      await broadcastOfflineMapState({
        phase: "paused",
        loadedBytes: offset,
        totalBytes: Math.max(totalBytes, offset),
        pct: makePct(offset, Math.max(totalBytes, offset)),
        mode: "sw",
        error: message,
      });
    } else {
      await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
      await broadcastOfflineMapState({
        phase: "error",
        loadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        mode: "sw",
        error: message,
      });
    }
  }
}

self.addEventListener("backgroundfetchsuccess", (event) => {
  const reg = event.registration;
  if (reg && reg.id && reg.id !== OFFLINE_MAP_BG_FETCH_ID) return;
  event.waitUntil(
    (async () => {
      try {
        const records = await reg.matchAll();
        const first = records[0];
        if (!first) {
          throw new Error("Offline map download returned no data.");
        }
        const res = await first.responseReady;
        if (!res || !res.ok) {
          throw new Error(`Download failed (${res ? res.status : "unknown"}).`);
        }
        const expectedLen = Number(res.headers?.get("content-length")) || 0;
        const blob = await res.blob();
        await commitOfflineMapBlob(blob, expectedLen);
        if (typeof event.updateUI === "function") {
          await Promise.resolve(event.updateUI({ title: "Offline map saved" })).catch(() => {});
        }
        await broadcastOfflineMapState({
          phase: "saved",
          bytes: blob.size,
          backend: "cache",
          loadedBytes: blob.size,
          totalBytes: blob.size,
          pct: 100,
          mode: "background-fetch",
          error: null,
        });
      } catch (err) {
        if (typeof event.updateUI === "function") {
          await Promise.resolve(event.updateUI({ title: "Offline map download failed" })).catch(
            () => {},
          );
        }
        await broadcastOfflineMapState({
          phase: "error",
          loadedBytes: 0,
          totalBytes: 0,
          pct: 0,
          mode: "background-fetch",
          error: err instanceof Error ? err.message : "Could not verify offline map download.",
        });
      }
    })(),
  );
});

self.addEventListener("backgroundfetchfail", (event) => {
  const reg = event.registration;
  if (reg && reg.id && reg.id !== OFFLINE_MAP_BG_FETCH_ID) return;
  const reason = reg?.failureReason;
  const error =
    reason === "quota-exceeded"
      ? "Not enough free storage on this device to save the offline map."
      : reason === "bad-status"
        ? "Map server returned an error during download."
        : "Offline map download was interrupted before finishing.";
  event.waitUntil(
    (async () => {
      if (typeof event.updateUI === "function") {
        await Promise.resolve(event.updateUI({ title: "Offline map download failed" })).catch(
          () => {},
        );
      }
      await broadcastOfflineMapState({
        phase: "error",
        loadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        mode: "background-fetch",
        error,
      });
    })(),
  );
});

self.addEventListener("backgroundfetchabort", (event) => {
  const reg = event.registration;
  if (reg && reg.id && reg.id !== OFFLINE_MAP_BG_FETCH_ID) return;
  event.waitUntil(
    (async () => {
      await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
      await broadcastOfflineMapState({
        phase: "idle",
        loadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        mode: null,
        error: null,
      });
    })(),
  );
});

self.addEventListener("backgroundfetchclick", (event) => {
  const reg = event.registration;
  if (reg && reg.id && reg.id !== OFFLINE_MAP_BG_FETCH_ID) return;
  event.waitUntil(openOrFocusSettingsUrl());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "OFFLINE_MAP_STATUS") {
    const reply = activeSwDownload
      ? { type: "OFFLINE_MAP_STATE", ...activeSwDownload.state }
      : { type: "OFFLINE_MAP_STATE", phase: "sw-idle" };
    if (event.source && typeof event.source.postMessage === "function") {
      event.source.postMessage(reply);
    }
    return;
  }

  if (data.type === "OFFLINE_MAP_CANCEL") {
    event.waitUntil(
      (async () => {
        if (activeSwDownload) {
          const job = activeSwDownload;
          activeSwDownload = null;
          job.abortController.abort();
        }
        await caches.delete(OFFLINE_MAP_PARTS_CACHE_NAME).catch(() => {});
        await broadcastOfflineMapState({
          phase: "idle",
          loadedBytes: 0,
          totalBytes: 0,
          pct: 0,
          mode: null,
          error: null,
        });
      })(),
    );
    return;
  }

  if (data.type === "OFFLINE_MAP_START") {
    let resolvedUrl = "";
    try {
      const parsed = new URL(data.url, self.location.origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        resolvedUrl = parsed.href;
      }
    } catch {
      resolvedUrl = "";
    }
    if (!resolvedUrl) return;

    if (activeSwDownload) {
      const reply = { type: "OFFLINE_MAP_STATE", ...activeSwDownload.state };
      if (event.source && typeof event.source.postMessage === "function") {
        event.source.postMessage(reply);
      }
      return;
    }

    const expectedBytes =
      typeof data.expectedBytes === "number" && data.expectedBytes > 0 ? data.expectedBytes : 0;
    const resume = data.resume !== false;
    event.waitUntil(runSwOfflineMapDownload(resolvedUrl, expectedBytes, resume));
  }
});
