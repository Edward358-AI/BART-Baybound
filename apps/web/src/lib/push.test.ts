import { describe, expect, it } from "vitest";

import { detectPushEnvironment, uint8ArrayToBase64Url, urlBase64ToUint8Array } from "./push";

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
});
