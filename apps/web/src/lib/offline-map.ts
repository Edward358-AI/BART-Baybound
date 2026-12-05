import { PMTiles, type Header, type RangeResponse, type Source } from "pmtiles";
import type { AddProtocolAction } from "maplibre-gl";

export const MAP_OFFLINE_TILES_URL =
  process.env.NEXT_PUBLIC_MAP_OFFLINE_TILES_URL?.trim() || "/map/bay-area-offline.pmtiles";

/** Measured size of `bay-area-offline.pmtiles` (zoom 0–14 around BART, T-22). */
export const DEFAULT_OFFLINE_MAP_BYTES = 43_736_592;

const OFFLINE_OPFS_FILENAME = "bay-area-offline.pmtiles";
const OFFLINE_OPFS_TEMP_FILENAME = "bay-area-offline.pmtiles.part";
// Must not start with "tidebound-" so the service worker activate cleanup never deletes it.
const OFFLINE_CACHE_NAME = "offline-map-v1";
const OFFLINE_CACHE_KEY = "/offline/bay-area-offline.pmtiles";
const ONLINE_ARCHIVE_TIMEOUT_MS = 6_000;

export type OfflineMapBackend = "opfs" | "cache";

export interface OfflineMapStatus {
  saved: boolean;
  bytes: number | null;
  backend: OfflineMapBackend | null;
}

class BlobRangeSource implements Source {
  constructor(
    private readonly blob: Blob,
    private readonly key: string,
  ) {}

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const data = await this.blob.slice(offset, offset + length).arrayBuffer();
    return { data };
  }
}

function toArrayBuffer(bytes: ArrayBuffer | ArrayBufferView): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return copy.buffer;
}

async function getOpfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null;
  try {
    return await navigator.storage.getDirectory();
  } catch {
    return null;
  }
}

async function readOpfsBlob(): Promise<Blob | null> {
  const root = await getOpfsRoot();
  if (!root) return null;
  try {
    const handle = await root.getFileHandle(OFFLINE_OPFS_FILENAME);
    return await handle.getFile();
  } catch {
    return null;
  }
}

async function readCacheBlob(): Promise<Blob | null> {
  if (typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const res = await cache.match(OFFLINE_CACHE_KEY);
    if (!res) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

let cachedOfflinePmtiles: PMTiles | null | undefined;
const offlineMapListeners = new Set<() => void>();

export function onOfflineMapChange(listener: () => void): () => void {
  offlineMapListeners.add(listener);
  return () => {
    offlineMapListeners.delete(listener);
  };
}

export function invalidateOfflinePmtiles(): void {
  cachedOfflinePmtiles = undefined;
  for (const listener of offlineMapListeners) {
    listener();
  }
}

export async function getOfflineMapStatus(): Promise<OfflineMapStatus> {
  const opfsFile = await readOpfsBlob();
  if (opfsFile && opfsFile.size > 0) {
    return { saved: true, bytes: opfsFile.size, backend: "opfs" };
  }
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const res = await cache.match(OFFLINE_CACHE_KEY);
      if (res) {
        const headerLen = Number(res.headers.get("content-length"));
        const bytes =
          Number.isFinite(headerLen) && headerLen > 0 ? headerLen : (await res.blob()).size;
        if (bytes > 0) {
          return { saved: true, bytes, backend: "cache" };
        }
      }
    } catch {
      // Ignore cache read failures.
    }
  }
  return { saved: false, bytes: null, backend: null };
}

export async function fetchOfflineMapSize(signal?: AbortSignal): Promise<number> {
  try {
    const res = await fetch(MAP_OFFLINE_TILES_URL, { method: "HEAD", signal });
    const len = Number(res.headers.get("content-length"));
    if (res.ok && Number.isFinite(len) && len > 0) {
      return len;
    }
  } catch {
    // Fall back to known archive size when offline or HEAD is unavailable.
  }
  return DEFAULT_OFFLINE_MAP_BYTES;
}

async function openSavedOfflinePmtiles(): Promise<PMTiles | null> {
  if (cachedOfflinePmtiles !== undefined) return cachedOfflinePmtiles;
  const opfsBlob = await readOpfsBlob();
  if (opfsBlob && opfsBlob.size > 0) {
    cachedOfflinePmtiles = new PMTiles(new BlobRangeSource(opfsBlob, "opfs://bay-area-offline"));
    return cachedOfflinePmtiles;
  }
  const cacheBlob = await readCacheBlob();
  if (cacheBlob && cacheBlob.size > 0) {
    cachedOfflinePmtiles = new PMTiles(new BlobRangeSource(cacheBlob, "cache://bay-area-offline"));
    return cachedOfflinePmtiles;
  }
  cachedOfflinePmtiles = null;
  return null;
}

export async function saveOfflineMap(opts?: {
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<{ bytes: number; backend: OfflineMapBackend }> {
  if (typeof navigator !== "undefined" && navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Persistence request is best-effort.
    }
  }

  const res = await fetch(MAP_OFFLINE_TILES_URL, { signal: opts?.signal });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}).`);
  }

  const headerLen = Number(res.headers.get("content-length"));
  const expectedBytes =
    Number.isFinite(headerLen) && headerLen > 0 ? headerLen : DEFAULT_OFFLINE_MAP_BYTES;

  const root = await getOpfsRoot();
  let usedOpfs = false;
  let loaded = 0;

  if (root) {
    try {
      const partHandle = await root.getFileHandle(OFFLINE_OPFS_TEMP_FILENAME, { create: true });
      const writable =
        typeof (partHandle as { createWritable?: () => Promise<FileSystemWritableFileStream> })
          .createWritable === "function"
          ? await partHandle.createWritable()
          : null;

      if (writable && res.body) {
        usedOpfs = true;
        const reader = res.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            await writable.write(value);
            loaded += value.byteLength;
            opts?.onProgress?.(loaded, Math.max(expectedBytes, loaded));
          }
          await writable.close();

          const partFile = await partHandle.getFile();
          const finalHandle = await root.getFileHandle(OFFLINE_OPFS_FILENAME, { create: true });
          const moveFn = (partHandle as unknown as { move?: (name: string) => Promise<void> }).move;
          if (typeof moveFn === "function") {
            await moveFn.call(partHandle, OFFLINE_OPFS_FILENAME);
          } else {
            const finalWritable = await finalHandle.createWritable();
            await finalWritable.write(partFile);
            await finalWritable.close();
            await root.removeEntry(OFFLINE_OPFS_TEMP_FILENAME).catch(() => {});
          }
        } catch (err) {
          await writable.abort().catch(() => {});
          await root.removeEntry(OFFLINE_OPFS_TEMP_FILENAME).catch(() => {});
          throw err;
        }
      }
    } catch (err) {
      if (usedOpfs) throw err;
      // Fall through to Cache Storage when OPFS createWritable isn't supported (e.g., iOS Safari).
    }
  }

  if (!usedOpfs) {
    if (typeof caches === "undefined") {
      throw new Error("Offline storage isn't available in this browser.");
    }
    const chunks: BlobPart[] = [];
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(toArrayBuffer(value));
        loaded += value.byteLength;
        opts?.onProgress?.(loaded, Math.max(expectedBytes, loaded));
      }
    } else {
      const buf = await res.arrayBuffer();
      chunks.push(buf);
      loaded = buf.byteLength;
      opts?.onProgress?.(loaded, loaded);
    }

    const blob = new Blob(chunks, { type: "application/octet-stream" });
    loaded = blob.size;
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    await cache.put(
      OFFLINE_CACHE_KEY,
      new Response(blob, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(blob.size),
        },
      }),
    );
  }

  invalidateOfflinePmtiles();
  return { bytes: loaded, backend: usedOpfs ? "opfs" : "cache" };
}

export async function removeOfflineMap(): Promise<void> {
  const root = await getOpfsRoot();
  if (root) {
    await root.removeEntry(OFFLINE_OPFS_FILENAME).catch(() => {});
    await root.removeEntry(OFFLINE_OPFS_TEMP_FILENAME).catch(() => {});
  }
  if (typeof caches !== "undefined") {
    await caches.delete(OFFLINE_CACHE_NAME).catch(() => {});
  }
  invalidateOfflinePmtiles();
}

export function formatMb(bytes: number): string {
  const mb = bytes / 1_000_000;
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function formatOfflineMapStatusLabel(
  status: OfflineMapStatus,
  fallbackBytes = DEFAULT_OFFLINE_MAP_BYTES,
): string {
  return status.saved
    ? `Offline map saved (${formatMb(status.bytes ?? fallbackBytes)})`
    : "Offline map not saved";
}

export function isIosSafariNotStandalone(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const displayStandalone = window.matchMedia?.("(display-mode: standalone)")?.matches === true;
  return !navStandalone && !displayStandalone;
}

export interface PmtilesArchiveLike {
  getHeader(): Promise<
    Pick<Header, "minZoom" | "maxZoom" | "minLon" | "minLat" | "maxLon" | "maxLat">
  >;
  getZxy(
    z: number,
    x: number,
    y: number,
    signal?: AbortSignal,
  ): Promise<
    { data: ArrayBuffer | ArrayBufferView; cacheControl?: string; expires?: string } | undefined
  >;
}

const DEFAULT_FALLBACK_HEADER: Pick<
  Header,
  "minZoom" | "maxZoom" | "minLon" | "minLat" | "maxLon" | "maxLat"
> = {
  minZoom: 0,
  maxZoom: 14,
  minLon: -123.03,
  minLat: 37.1,
  maxLon: -121.25,
  maxLat: 38.32,
};

function stripHash(url: string): string {
  const idx = url.indexOf("#");
  return idx >= 0 ? url.slice(0, idx) : url;
}

function withTimeoutSignal(
  parent: AbortSignal,
  timeoutMs: number,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(parent.reason);
  if (parent.aborted) {
    ctrl.abort(parent.reason);
  } else {
    parent.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new Error("PMTiles request timed out")), timeoutMs);
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    },
  };
}

async function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Tile-by-tile PMTiles handler: requests each tile from the online archive first, and falls
 * back to the saved offline archive (or empty tile bytes so BART lines never blank) on failure.
 */
export function createFallbackPmtilesHandler(deps?: {
  isOnline?: () => boolean;
  getOnlineArchive?: (url: string) => PmtilesArchiveLike;
  getOfflineArchive?: () => Promise<PmtilesArchiveLike | null>;
  onlineTimeoutMs?: number;
}): AddProtocolAction {
  const onlineCache = new Map<string, PMTiles>();
  const onlineTimeoutMs = deps?.onlineTimeoutMs ?? ONLINE_ARCHIVE_TIMEOUT_MS;
  const isOnline =
    deps?.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine !== false);
  const getOnlineArchive =
    deps?.getOnlineArchive ??
    ((archiveUrl: string) => {
      let inst = onlineCache.get(archiveUrl);
      if (!inst) {
        inst = new PMTiles(archiveUrl);
        onlineCache.set(archiveUrl, inst);
      }
      return inst;
    });
  const getOfflineArchive = deps?.getOfflineArchive ?? openSavedOfflinePmtiles;

  return async (params, abortController) => {
    if (params.type === "json") {
      const rawUrl = stripHash(params.url);
      const archiveUrl = rawUrl.replace(/^pmtiles:\/\//, "");
      let header: Pick<
        Header,
        "minZoom" | "maxZoom" | "minLon" | "minLat" | "maxLon" | "maxLat"
      > | null = null;

      if (isOnline()) {
        const { signal, cleanup } = withTimeoutSignal(abortController.signal, onlineTimeoutMs);
        try {
          header = await raceWithSignal(getOnlineArchive(archiveUrl).getHeader(), signal);
        } catch (err) {
          onlineCache.delete(archiveUrl);
          if (abortController.signal.aborted) throw err;
          header = null;
        } finally {
          cleanup();
        }
      }
      abortController.signal.throwIfAborted();

      if (!header) {
        try {
          const offline = await getOfflineArchive();
          if (offline) header = await offline.getHeader();
        } catch {
          header = null;
        }
      }
      abortController.signal.throwIfAborted();

      const h = header ?? DEFAULT_FALLBACK_HEADER;
      return {
        data: {
          tiles: [`${rawUrl}/{z}/{x}/{y}`],
          minzoom: h.minZoom,
          maxzoom: h.maxZoom,
          bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
        },
      };
    }

    const match = /^pmtiles:\/\/(.+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!match) {
      throw new Error("Invalid PMTiles protocol URL");
    }

    const archiveUrl = stripHash(match[1]!);
    const z = Number(match[2]);
    const x = Number(match[3]);
    const y = Number(match[4]);

    if (isOnline()) {
      const online = getOnlineArchive(archiveUrl);
      const { signal, cleanup } = withTimeoutSignal(abortController.signal, onlineTimeoutMs);
      try {
        const res = await online.getZxy(z, x, y, signal);
        if (abortController.signal.aborted) abortController.signal.throwIfAborted();
        return res
          ? {
              data: toArrayBuffer(res.data),
              cacheControl: res.cacheControl,
              expires: res.expires,
            }
          : { data: new ArrayBuffer(0) };
      } catch (err) {
        if (abortController.signal.aborted) throw err;
        // Online fetch failed or timed out — fall through to saved offline archive.
      } finally {
        cleanup();
      }
    }

    try {
      const offline = await getOfflineArchive();
      if (offline) {
        const res = await offline.getZxy(z, x, y, abortController.signal);
        if (abortController.signal.aborted) abortController.signal.throwIfAborted();
        if (res) {
          return {
            data: toArrayBuffer(res.data),
            cacheControl: res.cacheControl,
            expires: res.expires,
          };
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) throw err;
    }

    return { data: new ArrayBuffer(0) };
  };
}
