import { afterEach, describe, expect, it, vi } from "vitest";

import {
  detectPushEnvironment,
  ensurePushSubscriptionWithResult,
  uint8ArrayToBase64Url,
  urlBase64ToUint8Array,
} from "./push";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("web push helpers", () => {
  it("round-trips base64url VAPID applicationServerKeys", () => {
    const sample =
      "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
    const bytes = urlBase64ToUint8Array(sample);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(uint8ArrayToBase64Url(bytes)).toBe(sample);
  });

  it("detects iOS Add-to-Home-Screen requirement separately from standalone PWAs and browsers", () => {
    const iosUa =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
    const androidUa =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36";

    expect(
      detectPushEnvironment({
        userAgent: iosUa,
        standalone: false,
        hasServiceWorker: false,
        hasPushManager: false,
        hasNotification: false,
      }),
    ).toBe("ios-install-required");

    expect(
      detectPushEnvironment({
        userAgent: iosUa,
        standalone: true,
        permission: "default",
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
      }),
    ).toBe("supported");

    expect(
      detectPushEnvironment({
        userAgent: androidUa,
        standalone: false,
        permission: "denied",
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
      }),
    ).toBe("denied");

    expect(
      detectPushEnvironment({
        userAgent: androidUa,
        standalone: false,
        hasServiceWorker: true,
        hasPushManager: false,
        hasNotification: true,
      }),
    ).toBe("unsupported");
  });

  it("registers the service worker on demand and surfaces push service errors cleanly", async () => {
    const validKey =
      "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
    const subscribeError = new Error("Registration failed - push service error");
    const register = vi.fn().mockResolvedValue({
      active: { state: "activated" },
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(null),
        subscribe: vi.fn().mockRejectedValue(subscribeError),
      },
    });

    vi.stubGlobal("window", {
      PushManager: function PushManager() {},
      location: { protocol: "http:", hostname: "localhost" },
    });
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 Chrome/126.0.0.0",
      serviceWorker: {
        getRegistration: vi.fn().mockResolvedValue(undefined),
        register,
        ready: new Promise(() => {}),
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ enabled: true, publicKey: validKey }),
      }),
    );

    const res = await ensurePushSubscriptionWithResult({ requestPermission: true });
    expect(register).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      ok: false,
      reason:
        'Browser push service failed. In Brave, enable "Use Google services for push messaging" in Privacy settings; private/incognito windows also block push.',
    });
  });

  it("times out cleanly instead of hanging when no service worker becomes active", async () => {
    vi.useFakeTimers();
    try {
      const validKey =
        "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
      vi.stubGlobal("window", {
        PushManager: function PushManager() {},
        location: { protocol: "http:", hostname: "localhost" },
      });
      vi.stubGlobal("Notification", { permission: "granted" });
      vi.stubGlobal("navigator", {
        userAgent: "Mozilla/5.0 Chrome/126.0.0.0",
        serviceWorker: {
          getRegistration: vi.fn().mockResolvedValue({ active: null }),
          register: vi.fn(),
          ready: new Promise(() => {}),
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ enabled: true, publicKey: validKey }),
        }),
      );

      const promise = ensurePushSubscriptionWithResult({ requestPermission: true });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(promise).resolves.toEqual({
        ok: false,
        reason: "Service worker is not active yet. Reload the page and try again.",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
