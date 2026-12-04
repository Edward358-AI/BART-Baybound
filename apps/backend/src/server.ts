import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { BartStaticData } from "@tidebound/bart-math";
import type { Express } from "express";
import type { Server as SocketIOServer } from "socket.io";

import { createApp } from "./app";
import { loadConfig, type BackendConfig } from "./config";
import { DisruptionWatcher } from "./disruptions/watcher";
import { BartPoller } from "./poller/bart-poller";
import { FileRawFeedLogger, NoopRawFeedLogger, type RawFeedLogger } from "./poller/raw-logger";
import { attachRealtime } from "./realtime/socket";
import { getStaticData } from "./static-data";
import { InMemorySessionStore } from "./stores/session-store";
import { InMemorySnapshotStore } from "./stores/snapshot-store";
import type { RealtimeSnapshot, SessionStore, SnapshotStore, SyncSession } from "./stores/types";

export interface BackendServerOptions {
  config?: BackendConfig;
  staticData?: BartStaticData;
  snapshotStore?: SnapshotStore;
  sessionStore?: SessionStore;
  rawLogger?: RawFeedLogger;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  enablePoller?: boolean;
  disruptionWatcher?: DisruptionWatcher;
}

export interface BackendServer {
  app: Express;
  httpServer: HttpServer;
  io: SocketIOServer;
  snapshotStore: SnapshotStore;
  sessionStore: SessionStore;
  poller: BartPoller;
  port: () => number;
  start: (port?: number) => Promise<number>;
  close: () => Promise<void>;
}

export function createBackendServer(options: BackendServerOptions = {}): BackendServer {
  const config = options.config ?? loadConfig();
  const staticData = options.staticData ?? getStaticData();
  const snapshotStore = options.snapshotStore ?? new InMemorySnapshotStore();
  const sessionStore = options.sessionStore ?? new InMemorySessionStore();
  const nowMs = options.nowMs ?? Date.now;
  const rawLogger =
    options.rawLogger ??
    (config.logDir ? new FileRawFeedLogger(config.logDir) : new NoopRawFeedLogger());

  const broadcastRef: {
    fn?: (session: SyncSession, snapshot: RealtimeSnapshot) => void;
  } = {};

  const disruptionWatcher =
    options.disruptionWatcher ?? new DisruptionWatcher({ staticData, snapshotStore, nowMs });
  disruptionWatcher.start();

  const app = createApp({
    staticData,
    snapshotStore,
    sessionStore,
    sessionTtlMs: config.sessionTtlMs,
    corsOrigin: config.corsOrigin,
    nowMs,
    disruptionWatcher,
    onSessionPlanned: (session, snapshot) => {
      broadcastRef.fn?.(session, snapshot);
    },
  });

  const httpServer = createServer(app);
  const realtime = attachRealtime(httpServer, {
    staticData,
    snapshotStore,
    sessionStore,
    corsOrigin: config.corsOrigin,
    nowMs,
  });
  broadcastRef.fn = realtime.broadcastPlanned;

  const poller = new BartPoller({
    staticData,
    snapshotStore,
    rawLogger,
    config,
    fetchFn: options.fetchFn,
    nowMs,
  });

  const pruneInterval = setInterval(() => {
    sessionStore.pruneExpired(nowMs());
  }, 60_000);
  pruneInterval.unref?.();

  const start = async (listenPort: number = config.port): Promise<number> => {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        httpServer.off("error", onError);
        resolve();
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListen);
      httpServer.listen(listenPort);
    });
    if (options.enablePoller) {
      poller.start();
    }
    return port();
  };

  const port = (): number => {
    const addr = httpServer.address();
    if (addr && typeof addr === "object") {
      return (addr as AddressInfo).port;
    }
    return config.port;
  };

  const close = async (): Promise<void> => {
    poller.stop();
    disruptionWatcher.stop();
    clearInterval(pruneInterval);
    await realtime.dispose();
    if (httpServer.listening) {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }
  };

  return {
    app,
    httpServer,
    io: realtime.io,
    snapshotStore,
    sessionStore,
    poller,
    port,
    start,
    close,
  };
}
