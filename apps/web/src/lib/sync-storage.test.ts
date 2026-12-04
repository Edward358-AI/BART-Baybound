import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it, vi } from "vitest";

import {
  clearStoredRiderCredentials,
  readStoredRiderId,
  readStoredRiderToken,
  writeStoredRiderCredentials,
} from "./sync-storage";

describe("sync-storage credentials", () => {
  it("stores and clears rider IDs alongside ephemeral riderTokens in localStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      writeStoredRiderCredentials("k7p4m2", "rider-1", "tok-abc");
      expect(readStoredRiderId("K7P4M2")).toBe("rider-1");
      expect(readStoredRiderToken("k7p4m2")).toBe("tok-abc");
      expect(JSON.parse(store.get(STORAGE_KEYS.syncRiders)!)).toEqual({ K7P4M2: "rider-1" });
      expect(JSON.parse(store.get(STORAGE_KEYS.syncTokens)!)).toEqual({ K7P4M2: "tok-abc" });

      clearStoredRiderCredentials("K7P4M2");
      expect(readStoredRiderId("K7P4M2")).toBeNull();
      expect(readStoredRiderToken("K7P4M2")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
