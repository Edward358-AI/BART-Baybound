"use client";

import type { StationId } from "@tidebound/bart-data";
import type { Disruption } from "@tidebound/bart-math";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ApiError, fetchAlerts, fetchDepartures, fetchTrainDetail, fetchTrains } from "./api";
import { shouldAcceptSnapshot } from "./format";
import {
  MOCK_ALERTS,
  MOCK_SNAPSHOT,
  MOCK_TRAINS,
  SAMPLE_DATA_ONLY,
  getMockDeparturesForStation,
} from "./mock-data";
import { normalizeSocketTrain, subscribeTrain } from "./realtime";
import { noteServerTime, serverNowMs } from "./server-clock";
import type {
  EnrichedDeparture,
  PlannedAdvisory,
  ServiceAlert,
  SnapshotMeta,
  TrackedTrain,
} from "./types";

interface LiveDataContextValue {
  alerts: readonly ServiceAlert[];
  planned: readonly PlannedAdvisory[];
  snapshot: SnapshotMeta;
  offline: boolean;
  reportSnapshot: (meta: SnapshotMeta, source?: "live" | "alerts") => void;
  setOffline: (offline: boolean) => void;
}

const INITIAL_LIVE_SNAPSHOT: SnapshotMeta = {
  version: 0,
  updatedAtMs: null,
  ageMs: null,
  stale: false,
};

const LiveDataContext = createContext<LiveDataContextValue | null>(null);

export function LiveDataProvider({ children }: { children: ReactNode }) {
  const [alerts, setAlerts] = useState<readonly ServiceAlert[]>(
    SAMPLE_DATA_ONLY ? MOCK_ALERTS : [],
  );
  const [planned, setPlanned] = useState<readonly PlannedAdvisory[]>([]);
  const [snapshot, setSnapshot] = useState<SnapshotMeta>(
    SAMPLE_DATA_ONLY ? MOCK_SNAPSHOT : INITIAL_LIVE_SNAPSHOT,
  );
  const [offline, setOffline] = useState(false);

  const reportSnapshot = useCallback((next: SnapshotMeta, source: "live" | "alerts" = "live") => {
    noteServerTime(next);
    const stamped: SnapshotMeta = { ...next, source, receivedAtMs: serverNowMs() };
    setSnapshot((prev) => (shouldAcceptSnapshot(prev, stamped) ? stamped : prev));
    setOffline(false);
  }, []);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) return;

    let cancelled = false;
    let controller: AbortController | null = null;

    const loadAlerts = async () => {
      if (document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      try {
        const res = await fetchAlerts({ signal: controller.signal });
        if (cancelled) return;
        setAlerts(res.alerts);
        setPlanned(res.planned ?? []);
        reportSnapshot(res.snapshot, "alerts");
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        setOffline(true);
      }
    };

    void loadAlerts();
    const timer = window.setInterval(() => {
      void loadAlerts();
    }, 60_000);

    const onVisibility = () => {
      if (!document.hidden) {
        void loadAlerts();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [reportSnapshot]);

  const value = useMemo<LiveDataContextValue>(
    () => ({
      alerts,
      planned,
      snapshot,
      offline,
      reportSnapshot,
      setOffline,
    }),
    [alerts, offline, planned, reportSnapshot, snapshot],
  );

  return <LiveDataContext.Provider value={value}>{children}</LiveDataContext.Provider>;
}

export function useLiveData(): LiveDataContextValue {
  const ctx = useContext(LiveDataContext);
  if (!ctx) {
    throw new Error("useLiveData must be used within LiveDataProvider");
  }
  return ctx;
}

export function useLiveDepartures(
  stationId: StationId,
  opts?: { intervalMs?: number; enabled?: boolean },
): {
  departures: readonly EnrichedDeparture[];
  alerts: readonly ServiceAlert[];
  loading: boolean;
  error: string | null;
} {
  const { reportSnapshot, setOffline, alerts: globalAlerts } = useLiveData();
  const intervalMs = opts?.intervalMs ?? 15_000;
  const enabled = opts?.enabled ?? true;

  const [departures, setDepartures] = useState<readonly EnrichedDeparture[]>(() =>
    SAMPLE_DATA_ONLY ? getMockDeparturesForStation(stationId) : [],
  );
  const [stationAlerts, setStationAlerts] = useState<readonly ServiceAlert[]>(() =>
    SAMPLE_DATA_ONLY ? MOCK_ALERTS.filter((a) => a.affectedStationIds.includes(stationId)) : [],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) {
      setDepartures(getMockDeparturesForStation(stationId));
      setStationAlerts(MOCK_ALERTS.filter((a) => a.affectedStationIds.includes(stationId)));
      setLoading(false);
      setError(null);
      return;
    }
    if (!enabled) return;

    hasLoadedRef.current = false;
    setDepartures([]);
    setStationAlerts([]);
    setError(null);
    let cancelled = false;
    let controller: AbortController | null = null;
    let spinnerTimer: number | null = null;

    const load = async (initial: boolean) => {
      if (document.hidden && !initial) return;
      controller?.abort();
      controller = new AbortController();

      if (initial && !hasLoadedRef.current) {
        spinnerTimer = window.setTimeout(() => {
          if (!cancelled && !hasLoadedRef.current) {
            setLoading(true);
          }
        }, 300);
      }

      try {
        const res = await fetchDepartures(stationId, { signal: controller.signal });
        if (cancelled) return;
        hasLoadedRef.current = true;
        if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
        setDepartures(res.departures);
        setStationAlerts(res.alerts);
        setLoading(false);
        setError(null);
        reportSnapshot(res.snapshot, "alerts");
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
        setLoading(false);
        setError(err instanceof ApiError ? err.message : "Could not load departures.");
        setOffline(true);
      }
    };

    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, intervalMs);

    const onVisibility = () => {
      if (!document.hidden) {
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, intervalMs, reportSnapshot, setOffline, stationId]);

  const effectiveAlerts = SAMPLE_DATA_ONLY
    ? stationAlerts
    : stationAlerts.length > 0
      ? stationAlerts
      : globalAlerts.filter((a) => a.affectedStationIds.includes(stationId));

  return {
    departures,
    alerts: effectiveAlerts,
    loading,
    error,
  };
}

export function useLiveTrains(intervalMs = 10_000): {
  trains: readonly TrackedTrain[];
  disruptions: readonly Disruption[];
  loading: boolean;
} {
  const { reportSnapshot, setOffline } = useLiveData();
  const [trains, setTrains] = useState<readonly TrackedTrain[]>(
    SAMPLE_DATA_ONLY ? MOCK_TRAINS : [],
  );
  const [disruptions, setDisruptions] = useState<readonly Disruption[]>([]);
  const [loading, setLoading] = useState(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) {
      setTrains(MOCK_TRAINS);
      setDisruptions([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    let controller: AbortController | null = null;
    let spinnerTimer: number | null = null;

    const load = async (initial: boolean) => {
      if (document.hidden && !initial) return;
      controller?.abort();
      controller = new AbortController();

      if (initial && !hasLoadedRef.current) {
        spinnerTimer = window.setTimeout(() => {
          if (!cancelled && !hasLoadedRef.current) {
            setLoading(true);
          }
        }, 300);
      }

      try {
        const res = await fetchTrains(undefined, { signal: controller.signal });
        if (cancelled) return;
        hasLoadedRef.current = true;
        if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
        setTrains(res.trains);
        setDisruptions(res.disruptions);
        setLoading(false);
        reportSnapshot(res.snapshot, "alerts");
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
        setLoading(false);
        setOffline(true);
      }
    };

    void load(true);
    const timer = window.setInterval(() => {
      void load(false);
    }, intervalMs);

    const onVisibility = () => {
      if (!document.hidden) {
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      if (spinnerTimer !== null) window.clearTimeout(spinnerTimer);
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [intervalMs, reportSnapshot, setOffline]);

  return { trains, disruptions, loading };
}

export function useLiveTrainDetail(
  tripId: string | null,
  opts?: { liveSocket?: boolean },
): { train: TrackedTrain | null; loading: boolean } {
  const { reportSnapshot } = useLiveData();
  const liveSocket = opts?.liveSocket ?? false;
  const [train, setTrain] = useState<TrackedTrain | null>(() =>
    SAMPLE_DATA_ONLY && tripId ? (MOCK_TRAINS.find((t) => t.tripId === tripId) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!tripId) {
      setTrain(null);
      setLoading(false);
      return;
    }

    if (SAMPLE_DATA_ONLY) {
      setTrain(MOCK_TRAINS.find((t) => t.tripId === tripId) ?? null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const spinnerTimer = window.setTimeout(() => {
      if (!cancelled) setLoading(true);
    }, 300);

    void fetchTrainDetail(tripId, { signal: controller.signal })
      .then((res) => {
        if (cancelled) return;
        window.clearTimeout(spinnerTimer);
        setLoading(false);
        setTrain(res.train);
        reportSnapshot(res.snapshot, "alerts");
      })
      .catch((err) => {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        window.clearTimeout(spinnerTimer);
        setLoading(false);
      });

    let unsub = () => {};
    if (liveSocket) {
      unsub = subscribeTrain(tripId, (payload) => {
        if (cancelled) return;
        reportSnapshot(payload.snapshot);
        setTrain(normalizeSocketTrain(payload.train));
      });
    }

    return () => {
      cancelled = true;
      window.clearTimeout(spinnerTimer);
      controller.abort();
      unsub();
    };
  }, [liveSocket, reportSnapshot, tripId]);

  return { train, loading };
}
