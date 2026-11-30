/// <reference lib="webworker" />
// Downloads routing.json and runs RAPTOR off the main thread, so planning never janks the map.

import { createEngine, type PlanRequest, type Schedule } from "./engine";
import type { DatedJourneys } from "./plan-day";
import type { PackedRoutingBundle } from "./types";

export type RoutingRequest =
  | { type: "load"; region: string; url: string; schedule: Schedule }
  | { type: "plan"; id: number; region: string; request: PlanRequest };

export type RoutingResponse =
  | { type: "ready"; region: string }
  | { type: "error"; region: string }
  | { type: "result"; id: number; result: DatedJourneys };

type Engine = ReturnType<typeof createEngine>;
const engines = new Map<string, Promise<Engine>>();

self.onmessage = async (event: MessageEvent<RoutingRequest>) => {
  const msg = event.data;
  if (msg.type === "load") {
    const loading = engines.get(msg.region) ?? fetchEngine(msg.url, msg.schedule);
    engines.set(msg.region, loading);
    try {
      await loading;
      self.postMessage({ type: "ready", region: msg.region } satisfies RoutingResponse);
    } catch {
      // A failed download must not stick: the next load tries again.
      engines.delete(msg.region);
      self.postMessage({ type: "error", region: msg.region } satisfies RoutingResponse);
    }
    return;
  }
  try {
    const engine = await engines.get(msg.region);
    if (!engine) return;
    self.postMessage({ type: "result", id: msg.id, result: engine.plan(msg.request) } satisfies RoutingResponse);
  } catch {
    self.postMessage({ type: "error", region: msg.region } satisfies RoutingResponse);
  }
};

async function fetchEngine(url: string, schedule: Schedule): Promise<Engine> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return createEngine((await res.json()) as PackedRoutingBundle, schedule);
}
