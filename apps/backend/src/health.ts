import { DATA_VERSION } from "@tidebound/bart-data";

export interface HealthPayload {
  status: "ok";
  service: "tidebound-backend";
  dataVersion: string;
  time: string;
}

export function buildHealthPayload(now: Date = new Date()): HealthPayload {
  return {
    status: "ok",
    service: "tidebound-backend",
    dataVersion: DATA_VERSION,
    time: now.toISOString(),
  };
}
