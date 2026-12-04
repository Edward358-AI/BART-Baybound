import { randomInt } from "node:crypto";

import { DebouncedJsonPersister, readJsonFile } from "./file-state";
import type { SessionStore, SyncSession, SyncSessionStatus } from "./types";

/** 32-character alphabet excluding visually ambiguous glyphs (`0`, `1`, `I`, `O`). */
export const SHARE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const SHARE_CODE_LENGTH = 6;

export interface SessionStoreOptions {
  filePath?: string | null;
  nowMs?: () => number;
  persistDebounceMs?: number;
}

const VALID_SYNC_STATUSES = new Set<SyncSessionStatus>([
  "WAITING",
  "SYNC_OK",
  "ADJUSTED",
  "BROKEN",
  "NO_SERVICE",
]);

function isValidPersistedSession(raw: unknown, nowMs: number): raw is SyncSession {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Record<string, unknown>;
  if (typeof s.code !== "string" || !s.code.trim()) return false;
  if (
    typeof s.createdAtMs !== "number" ||
    !Number.isFinite(s.createdAtMs) ||
    typeof s.updatedAtMs !== "number" ||
    !Number.isFinite(s.updatedAtMs) ||
    typeof s.expiresAtMs !== "number" ||
    !Number.isFinite(s.expiresAtMs) ||
    nowMs >= s.expiresAtMs
  ) {
    return false;
  }
  if (!Array.isArray(s.riders)) return false;
  if (!s.padding || typeof s.padding !== "object") return false;
  if (typeof s.status !== "string" || !VALID_SYNC_STATUSES.has(s.status as SyncSessionStatus)) {
    return false;
  }
  return true;
}

export function generateShareCode(exists?: (code: string) => boolean): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    let code = "";
    for (let i = 0; i < SHARE_CODE_LENGTH; i++) {
      code += SHARE_CODE_ALPHABET[randomInt(SHARE_CODE_ALPHABET.length)]!;
    }
    if (!exists || !exists(code)) {
      return code;
    }
  }
  throw new Error("Failed to generate a unique share code");
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SyncSession>();
  private readonly nowMs: () => number;
  private readonly persister: DebouncedJsonPersister | null;

  constructor(options: SessionStoreOptions = {}) {
    this.nowMs = options.nowMs ?? Date.now;
    const filePath = options.filePath?.trim();
    if (filePath) {
      this.persister = new DebouncedJsonPersister(
        filePath,
        () => this.serializeActive(),
        options.persistDebounceMs ?? 200,
      );
      this.loadFromDisk(filePath);
    } else {
      this.persister = null;
    }
  }

  private normalizeCode(code: string): string {
    return code.trim().toUpperCase();
  }

  private loadFromDisk(filePath: string): void {
    const parsed = readJsonFile(filePath);
    if (!parsed || typeof parsed !== "object") return;
    const payload = parsed as { version?: unknown; sessions?: unknown };
    if (payload.version !== 1 || !Array.isArray(payload.sessions)) return;

    const now = this.nowMs();
    for (const item of payload.sessions) {
      if (!isValidPersistedSession(item, now)) continue;
      const code = this.normalizeCode(item.code);
      this.sessions.set(code, {
        ...item,
        code,
        // Snapshots restart at version 0 after a process restart; ensure the first live poll re-evaluates.
        lastSnapshotVersion: 0,
      });
    }
  }

  private serializeActive(): { version: 1; sessions: SyncSession[] } {
    const now = this.nowMs();
    const active: SyncSession[] = [];
    for (const session of this.sessions.values()) {
      if (now < session.expiresAtMs) {
        active.push(session);
      }
    }
    return { version: 1, sessions: active };
  }

  create(session: SyncSession): SyncSession {
    const code = this.normalizeCode(session.code);
    const stored: SyncSession = { ...session, code };
    this.sessions.set(code, stored);
    this.persister?.schedule();
    return stored;
  }

  get(code: string, nowMs: number = this.nowMs()): SyncSession | null {
    const key = this.normalizeCode(code);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (nowMs >= session.expiresAtMs) {
      this.sessions.delete(key);
      this.persister?.schedule();
      return null;
    }
    return session;
  }

  save(session: SyncSession): SyncSession {
    const code = this.normalizeCode(session.code);
    const stored: SyncSession = { ...session, code };
    this.sessions.set(code, stored);
    this.persister?.schedule();
    return stored;
  }

  delete(code: string): boolean {
    const deleted = this.sessions.delete(this.normalizeCode(code));
    if (deleted) {
      this.persister?.schedule();
    }
    return deleted;
  }

  listActive(nowMs: number = this.nowMs()): SyncSession[] {
    const active: SyncSession[] = [];
    let removed = false;
    for (const [key, session] of this.sessions) {
      if (nowMs >= session.expiresAtMs) {
        this.sessions.delete(key);
        removed = true;
      } else {
        active.push(session);
      }
    }
    if (removed) {
      this.persister?.schedule();
    }
    return active;
  }

  pruneExpired(nowMs: number = this.nowMs()): number {
    let removed = 0;
    for (const [key, session] of this.sessions) {
      if (nowMs >= session.expiresAtMs) {
        this.sessions.delete(key);
        removed++;
      }
    }
    if (removed > 0) {
      this.persister?.schedule();
    }
    return removed;
  }

  flush(): void {
    this.persister?.flush();
  }
}
