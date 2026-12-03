import { describe, expect, it } from "vitest";

import { resolveMapSheetSnap, resolveModalSheetSnap } from "./sheet-drag";

describe("resolveModalSheetSnap", () => {
  const base = {
    startSnap: "default" as const,
    startHeight: 420,
    naturalHeight: 420,
    fullHeight: 780,
  };

  it("expands on a fast upward flick when room exists", () => {
    expect(resolveModalSheetSnap({ ...base, deltaY: -40, velocityY: -0.6 })).toBe("full");
  });

  it("stays default on upward flick if sheet already fills nearly fullHeight", () => {
    expect(
      resolveModalSheetSnap({
        ...base,
        startHeight: 750,
        naturalHeight: 750,
        fullHeight: 780,
        deltaY: -40,
        velocityY: -0.6,
      }),
    ).toBe("default");
  });

  it("collapses full -> default on a moderate downward flick", () => {
    expect(
      resolveModalSheetSnap({
        ...base,
        startSnap: "full",
        startHeight: 780,
        deltaY: 90,
        velocityY: 0.65,
      }),
    ).toBe("default");
  });

  it("dismisses on a fast downward flick from default height", () => {
    expect(resolveModalSheetSnap({ ...base, deltaY: 60, velocityY: 0.7 })).toBe("closed");
  });

  it("dismisses on a deliberate downward drag past threshold", () => {
    expect(resolveModalSheetSnap({ ...base, deltaY: 140, velocityY: 0.1 })).toBe("closed");
  });

  it("locks back to default when released near natural height", () => {
    expect(resolveModalSheetSnap({ ...base, deltaY: 30, velocityY: 0.05 })).toBe("default");
  });

  it("locks to full when dragged past the midpoint toward fullHeight", () => {
    expect(resolveModalSheetSnap({ ...base, deltaY: -220, velocityY: -0.1 })).toBe("full");
  });
});

describe("resolveMapSheetSnap", () => {
  const base = {
    peekHeight: 76,
    halfHeight: 320,
    fullHeight: 760,
  };

  it("steps up peek -> half -> full on fast upward flicks", () => {
    expect(
      resolveMapSheetSnap({
        ...base,
        startSnap: "peek",
        height: 120,
        deltaY: -44,
        velocityY: -0.6,
      }),
    ).toBe("half");
    expect(
      resolveMapSheetSnap({
        ...base,
        startSnap: "half",
        height: 370,
        deltaY: -50,
        velocityY: -0.6,
      }),
    ).toBe("full");
  });

  it("steps down full -> half -> peek on fast downward flicks", () => {
    expect(
      resolveMapSheetSnap({ ...base, startSnap: "full", height: 700, deltaY: 60, velocityY: 0.6 }),
    ).toBe("half");
    expect(
      resolveMapSheetSnap({ ...base, startSnap: "half", height: 270, deltaY: 50, velocityY: 0.6 }),
    ).toBe("peek");
  });

  it("snaps slow drags to the nearest detent", () => {
    expect(
      resolveMapSheetSnap({
        ...base,
        startSnap: "peek",
        height: 150,
        deltaY: -74,
        velocityY: -0.1,
      }),
    ).toBe("peek");
    expect(
      resolveMapSheetSnap({
        ...base,
        startSnap: "peek",
        height: 260,
        deltaY: -184,
        velocityY: -0.1,
      }),
    ).toBe("half");
    expect(
      resolveMapSheetSnap({
        ...base,
        startSnap: "half",
        height: 610,
        deltaY: -290,
        velocityY: -0.1,
      }),
    ).toBe("full");
  });
});
