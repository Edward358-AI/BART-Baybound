import { randomInt } from "node:crypto";

import type { SessionStore, SyncSession } from "./types";

/** 32-character alphabet excluding visually ambiguous glyphs (`0`, `1`, `I`, `O`). */
export const SHARE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const SHARE_CODE_LENGTH = 6;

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

  private normalizeCode(code: string): string {
    return code.trim().toUpperCase();
  }

  create(session: SyncSession): SyncSession {
    const code = this.normalizeCode(session.code);
    const stored: SyncSession = { ...session, code };
    this.sessions.set(code, stored);
    return stored;
  }

  get(code: string, nowMs: number = Date.now()): SyncSession | null {
    const key = this.normalizeCode(code);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (nowMs >= session.expiresAtMs) {
      this.sessions.delete(key);
      return null;
    }
    return session;
  }

  save(session: SyncSession): SyncSession {
    const code = this.normalizeCode(session.code);
    const stored: SyncSession = { ...session, code };
    this.sessions.set(code, stored);
    return stored;
  }

  delete(code: string): boolean {
    return this.sessions.delete(this.normalizeCode(code));
  }

  listActive(nowMs: number = Date.now()): SyncSession[] {
    const active: SyncSession[] = [];
    for (const [key, session] of this.sessions) {
      if (nowMs >= session.expiresAtMs) {
        this.sessions.delete(key);
      } else {
        active.push(session);
      }
    }
    return active;
  }

  pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, session] of this.sessions) {
      if (nowMs >= session.expiresAtMs) {
        this.sessions.delete(key);
        removed++;
      }
    }
    return removed;
  }
}
