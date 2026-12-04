"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { networkVersion } from "@/lib/data/queries";
import type { NetworkBundle } from "@/lib/model/types";
import { withDataVersion } from "@/lib/pwa/dataVersion";
import type { DatedJourneys } from "@/lib/routing/plan-day";
import type { RoutingRequest, RoutingResponse } from "@/lib/routing/routing.worker";

export type JourneysState = "loading" | "ready" | "error";

/**
 * Plans in a Web Worker that also downloads routing.json (only once a plan is open).
 * The previous result stays on screen while a new one is computed, so the card never flickers;
 * answers to superseded requests are dropped by id.
 */
export function useJourneys(
  bundle: NetworkBundle,
  enabled: boolean,
  request: { from: string; to: string; allowedRoutes?: string[] } | null,
  departureMs: number | null,
  timeZone: string,
) {
  const client = useQueryClient();
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  const [state, setState] = useState<JourneysState>("loading");
  const [result, setResult] = useState<DatedJourneys | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const w = new Worker(new URL("../lib/routing/routing.worker.ts", import.meta.url));
    w.onmessage = (e: MessageEvent<RoutingResponse>) => {
      const msg = e.data;
      if (msg.type === "ready") setState("ready");
      else if (msg.type === "error") setState("error");
      else if (msg.id === lastId.current) setResult(msg.result);
    };
    worker.current = w;
    return () => {
      w.terminate();
      worker.current = null;
    };
  }, [enabled]);

  // The network is replaced only by a re-ingest; the worker keeps its engine per region otherwise.
  useEffect(() => {
    if (!enabled) return;
    // The engine is not ready until the worker answers this load, so plan requests wait for it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState("loading");
    const msg: RoutingRequest = {
      type: "load",
      region: bundle.region,
      url: withDataVersion(`/data/${bundle.region}/routing.json`, networkVersion(client, bundle.region)),
      schedule: { calendars: bundle.calendars, calendarDates: bundle.calendarDates },
    };
    worker.current?.postMessage(msg);
  }, [enabled, bundle, client]);

  const key = request ? `${request.from}|${request.to}|${request.allowedRoutes?.join(",") ?? ""}` : "";
  const requestRef = useRef(request);
  // Effects run in declaration order, so the plan effect below reads the current request.
  useEffect(() => {
    requestRef.current = request;
  });
  useEffect(() => {
    const id = ++lastId.current;
    const req = requestRef.current;
    if (!enabled || state !== "ready" || !req || departureMs === null) {
      if (!req || departureMs === null) setResult(null);
      return;
    }
    const msg: RoutingRequest = {
      type: "plan",
      id,
      region: bundle.region,
      request: { ...req, departureMs, timeZone },
    };
    worker.current?.postMessage(msg);
    // `key` stands for the request's contents, which requestRef holds.
  }, [enabled, state, key, departureMs, timeZone, bundle.region]);

  return { state, result };
}
