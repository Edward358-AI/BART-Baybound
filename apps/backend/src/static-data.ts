import { fares, lines, shapes, stations, timetable, transfers } from "@baybound/bart-data";
import type { BartStaticData } from "@baybound/bart-math";

const STATIC_DATA: BartStaticData = {
  stations,
  lines,
  timetable,
  fares,
  shapes,
  transfers,
};

/** Return the singleton `BartStaticData` bundle so `bart-math`'s WeakMap caches stay warm. */
export function getStaticData(): BartStaticData {
  return STATIC_DATA;
}
