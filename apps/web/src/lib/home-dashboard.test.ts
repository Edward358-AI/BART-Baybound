import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import {
  clampCarouselIndex,
  pickRandomStationId,
  readShowHomeFeatures,
  resolveSwipeDelta,
  stepCarouselIndex,
  writeShowHomeFeatures,
} from "./home-dashboard";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, value);
    },
  };
}

describe("home dashboard helpers", () => {
  it("picks a random station ID cleanly across edge rng values", () => {
    expect(pickRandomStationId([])).toBeNull();
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 0)).toBe("EMBR");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 0.5)).toBe("MONT");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => 1)).toBe("POWL");
    expect(pickRandomStationId(["EMBR", "MONT", "POWL"], () => Number.NaN)).toBe("EMBR");
  });

  it("clamps and wraps carousel indices safely", () => {
    expect(clampCarouselIndex(-2, 3)).toBe(0);
    expect(clampCarouselIndex(5, 3)).toBe(2);
    expect(clampCarouselIndex(1, 0)).toBe(0);

    expect(stepCarouselIndex(0, -1, 3)).toBe(2);
    expect(stepCarouselIndex(2, 1, 3)).toBe(0);
    expect(stepCarouselIndex(1, 1, 3)).toBe(2);
    expect(stepCarouselIndex(0, 1, 1)).toBe(0);
    expect(stepCarouselIndex(0, -1, 0)).toBe(0);
  });

  it("resolves horizontal swipe gestures while ignoring vertical scroll drags", () => {
    expect(resolveSwipeDelta(-64, 12)).toBe(1);
    expect(resolveSwipeDelta(64, -10)).toBe(-1);
    expect(resolveSwipeDelta(-30, 0)).toBe(0);
    expect(resolveSwipeDelta(-55, 60)).toBe(0);
    expect(resolveSwipeDelta(Number.NaN, 0)).toBe(0);
  });

  it("persists the home feature visibility preference with true default", () => {
    const storage = createMemoryStorage();
    expect(readShowHomeFeatures(storage)).toBe(true);

    writeShowHomeFeatures(false, storage);
    expect(storage.getItem(STORAGE_KEYS.showHomeFeatures)).toBe("0");
    expect(readShowHomeFeatures(storage)).toBe(false);

    writeShowHomeFeatures(true, storage);
    expect(storage.getItem(STORAGE_KEYS.showHomeFeatures)).toBe("1");
    expect(readShowHomeFeatures(storage)).toBe(true);

    expect(readShowHomeFeatures(null)).toBe(true);
  });
});
