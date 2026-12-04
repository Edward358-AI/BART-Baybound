import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import { clearActiveSyncStorage, readActiveSync, writeActiveSync } from "./sync-storage";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function createThrowingStorage(): Storage {
  const fail = () => {
    throw new Error("SecurityError: storage blocked");
  };
  return {
    get length() {
      return 0;
    },
    clear: fail,
    getItem: fail,
    key: () => null,
    removeItem: fail,
    setItem: fail,
  };
}

describe("activeSync storage", () => {
  it("writes and reads active sync with uppercase/trim normalization", () => {
    const storage = createMemoryStorage();
    const written = writeActiveSync(" k7p4m2 ", 2_000_000, storage);
    expect(written).toEqual({ code: "K7P4M2", expiresAtMs: 2_000_000 });

    const read = readActiveSync(1_500_000, storage);
    expect(read).toEqual({ code: "K7P4M2", expiresAtMs: 2_000_000 });
  });

  it("returns null and removes expired records from storage", () => {
    const storage = createMemoryStorage();
    writeActiveSync("ABC123", 1_000_000, storage);

    expect(readActiveSync(1_000_000, storage)).toBeNull();
    expect(storage.getItem(STORAGE_KEYS.activeSync)).toBeNull();
  });

  it("clears only matching code when specified, or unconditionally when omitted", () => {
    const storage = createMemoryStorage();
    writeActiveSync("ABC123", 2_000_000, storage);

    clearActiveSyncStorage("XYZ999", storage);
    expect(readActiveSync(1_000_000, storage)).toEqual({ code: "ABC123", expiresAtMs: 2_000_000 });

    clearActiveSyncStorage(" abc123 ", storage);
    expect(readActiveSync(1_000_000, storage)).toBeNull();

    writeActiveSync("DEF456", 2_000_000, storage);
    clearActiveSyncStorage(undefined, storage);
    expect(readActiveSync(1_000_000, storage)).toBeNull();
  });

  it("handles malformed JSON and throwing storage gracefully", () => {
    const storage = createMemoryStorage();
    storage.setItem(STORAGE_KEYS.activeSync, "{not valid json");
    expect(readActiveSync(1_000_000, storage)).toBeNull();

    storage.setItem(STORAGE_KEYS.activeSync, JSON.stringify({ code: "", expiresAtMs: 2_000_000 }));
    expect(readActiveSync(1_000_000, storage)).toBeNull();

    const blocked = createThrowingStorage();
    expect(() => writeActiveSync("ABC123", 2_000_000, blocked)).not.toThrow();
    expect(readActiveSync(1_000_000, blocked)).toBeNull();
    expect(() => clearActiveSyncStorage("ABC123", blocked)).not.toThrow();
  });
});
