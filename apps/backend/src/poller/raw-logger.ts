import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type { FeedKind } from "../stores/types";

export interface RawFeedLogger {
  append(feed: FeedKind, receivedAtMs: number, payload: Uint8Array | string): Promise<void>;
}

export class NoopRawFeedLogger implements RawFeedLogger {
  async append(): Promise<void> {
    // Intentionally empty (logging disabled or test mode).
  }
}

export class FileRawFeedLogger implements RawFeedLogger {
  private readonly logDir: string;
  private dirCreated = false;

  constructor(logDir: string) {
    this.logDir = logDir;
  }

  async append(feed: FeedKind, receivedAtMs: number, payload: Uint8Array | string): Promise<void> {
    try {
      if (!this.dirCreated) {
        await mkdir(this.logDir, { recursive: true });
        this.dirCreated = true;
      }
      const datePrefix = new Date(receivedAtMs).toISOString().slice(0, 10);
      const filePath = path.join(this.logDir, `${datePrefix}-${feed}.ndjson`);
      const record =
        typeof payload === "string"
          ? { receivedAtMs, feed, encoding: "utf8", payload }
          : {
              receivedAtMs,
              feed,
              encoding: "base64",
              payload: Buffer.from(payload).toString("base64"),
            };
      await appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");
    } catch (err) {
      console.error(`[RawFeedLogger] failed writing ${feed}:`, err);
    }
  }
}
