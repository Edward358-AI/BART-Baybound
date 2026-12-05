import { describe, expect, it, vi } from "vitest";

import { buildServiceWorkerUrl, clearAppCaches, ensureDevServiceWorkerNoCache } from "./sw-client";

describe("sw-client helpers", () => {
  it("builds dev=1 URL in development unless dev SW caching is explicitly enabled", () => {
    expect(buildServiceWorkerUrl({ isProd: false, enableDevSw: false, version: "123" })).toBe(
      "/sw.js?v=dev&dev=1",
    );
    expect(buildServiceWorkerUrl({ isProd: false, enableDevSw: true, version: "123" })).toBe(
      "/sw.js?v=123",
    );
    expect(buildServiceWorkerUrl({ isProd: true, enableDevSw: false, version: "abc 42" })).toBe(
      "/sw.js?v=abc%2042",
    );
  });

  it("upgrades an existing non-dev service worker in development without unregistering", async () => {
    const register = vi.fn().mockResolvedValue(undefined);
    const getRegistration = vi.fn().mockResolvedValue({
      active: { scriptURL: "https://tidebound.ts.net/sw.js?v=1700000000" },
    });

    const upgraded = await ensureDevServiceWorkerNoCache({
      isProd: false,
      enableDevSw: false,
      swContainer: { getRegistration, register },
    });

    expect(upgraded).toBe(true);
    expect(register).toHaveBeenCalledWith("/sw.js?v=dev&dev=1", { scope: "/" });

    // No-op once already on dev=1 or when no registration exists.
    register.mockClear();
    getRegistration.mockResolvedValueOnce({
      active: { scriptURL: "https://tidebound.ts.net/sw.js?v=dev&dev=1" },
    });
    expect(
      await ensureDevServiceWorkerNoCache({
        isProd: false,
        enableDevSw: false,
        swContainer: { getRegistration, register },
      }),
    ).toBe(false);
    expect(register).not.toHaveBeenCalled();

    getRegistration.mockResolvedValueOnce(undefined);
    expect(
      await ensureDevServiceWorkerNoCache({
        isProd: false,
        enableDevSw: false,
        swContainer: { getRegistration, register },
      }),
    ).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("clears tidebound app caches while preserving offline-map-v1 and triggering SW update", async () => {
    const deleted: string[] = [];
    const cachesApi = {
      async keys() {
        return ["tidebound-v12", "tidebound-dev", "offline-map-v1", "other"];
      },
      async delete(name: string) {
        deleted.push(name);
        return true;
      },
    };
    const update = vi.fn().mockResolvedValue(undefined);
    const register = vi.fn().mockResolvedValue(undefined);
    const getRegistration = vi.fn().mockResolvedValue({
      active: { scriptURL: "https://tidebound.org/sw.js?v=prod1" },
      update,
    });

    const result = await clearAppCaches({
      isProd: true,
      cachesApi,
      swContainer: { getRegistration, register },
    });

    expect(deleted).toEqual(["tidebound-v12", "tidebound-dev"]);
    expect(result).toEqual({ clearedCaches: 2, updatedSw: true });
    expect(update).toHaveBeenCalledTimes(1);
    expect(register).not.toHaveBeenCalled();
  });

  it("upgrades a stuck non-dev SW to dev=1 during clearAppCaches in development", async () => {
    const deleted: string[] = [];
    const register = vi.fn().mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(undefined);
    const getRegistration = vi.fn().mockResolvedValue({
      active: { scriptURL: "https://localhost:3100/sw.js?v=999" },
      update,
    });

    const result = await clearAppCaches({
      isProd: false,
      enableDevSw: false,
      cachesApi: {
        async keys() {
          return ["tidebound-999"];
        },
        async delete(name: string) {
          deleted.push(name);
          return true;
        },
      },
      swContainer: { getRegistration, register },
    });

    expect(deleted).toEqual(["tidebound-999"]);
    expect(register).toHaveBeenCalledWith("/sw.js?v=dev&dev=1", { scope: "/" });
    expect(update).not.toHaveBeenCalled();
    expect(result).toEqual({ clearedCaches: 1, updatedSw: true });
  });
});
