import { fares, stations } from "@tidebound/bart-data";
import { describe, expect, it } from "vitest";

import { calculateAllFares, calculateFare, formatCents } from "./fares";

describe("calculateFare", () => {
  it("resolves fares across all station pairs and rider categories in integer cents", () => {
    const categories = fares.categories.map((c) => c.key);
    for (const orig of stations) {
      for (const dest of stations) {
        const all = calculateAllFares(fares, orig.id, dest.id);
        expect(Object.keys(all).sort()).toEqual([...categories].sort());

        const clipper = calculateFare(fares, orig.id, dest.id, "clipper");
        const youth = calculateFare(fares, orig.id, dest.id, "youth");
        const senior = calculateFare(fares, orig.id, dest.id, "senior");
        const start = calculateFare(fares, orig.id, dest.id, "start");

        expect(clipper.currency).toBe("USD");
        expect(Number.isInteger(clipper.cents)).toBe(true);
        expect(clipper.cents).toBeGreaterThan(0);
        expect(senior.cents).toBeGreaterThan(0);
        expect(senior.cents).toBeLessThanOrEqual(youth.cents);
        expect(youth.cents).toBeLessThanOrEqual(clipper.cents);
        expect(start.cents).toBeLessThanOrEqual(clipper.cents);
      }
    }
  });

  it("defaults to clipper and handles excursion (same-station) fares", () => {
    const defaultFare = calculateFare(fares, "EMBR", "MCAR");
    const explicitClipper = calculateFare(fares, "EMBR", "MCAR", "clipper");
    expect(defaultFare).toEqual(explicitClipper);

    const excursion = calculateFare(fares, "EMBR", "EMBR");
    expect(excursion.cents).toBeGreaterThan(0);
  });

  it("throws descriptive errors for unknown stations or categories", () => {
    expect(() => calculateFare(fares, "NOPE", "EMBR")).toThrow(/origin/i);
    expect(() => calculateFare(fares, "EMBR", "NOPE")).toThrow(/EMBR -> NOPE/);
    expect(() => calculateFare(fares, "EMBR", "MCAR", "vip")).toThrow(/category/i);
  });
});

describe("formatCents", () => {
  it("formats integer cents cleanly", () => {
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(5)).toBe("$0.05");
    expect(formatCents(425)).toBe("$4.25");
    expect(formatCents(1010)).toBe("$10.10");
    expect(formatCents(-250)).toBe("-$2.50");
  });
});
