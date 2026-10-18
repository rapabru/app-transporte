"use client";

import dynamic from "next/dynamic";
import { CONNECTORS, REGION_IDS } from "@/lib/connectors";
import { useNetwork } from "@/lib/data/queries";
import { MODE_META } from "@/lib/model/modes";
import { MODES, type RegionId } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";
import DetailPanel from "./DetailPanel";
import RoutePlanner from "./RoutePlanner";
import SearchBox from "./SearchBox";

// MapLibre touches `window` at import time.
const TransitMap = dynamic(() => import("./TransitMap"), { ssr: false });

export default function TransitApp() {
  const { region, setRegion, modes, toggleMode } = useAppStore();
  const network = useNetwork(region);

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-slate-100 text-slate-900">
      <TransitMap bundle={network.data} />

      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 p-3 sm:max-w-md">
        <div className="pointer-events-auto flex flex-col gap-2 rounded-2xl bg-white/90 p-2 shadow backdrop-blur">
          <div className="flex items-center gap-2">
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value as RegionId)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm font-medium"
              aria-label="Región"
            >
              {REGION_IDS.map((id) => (
                <option key={id} value={id}>
                  {CONNECTORS[id].label}
                </option>
              ))}
            </select>
            <div className="flex-1">
              <SearchBox bundle={network.data} />
            </div>
          </div>
          <nav className="flex gap-1" aria-label="Modos de transporte">
            {MODES.map((mode) => {
              const { label, icon: Icon } = MODE_META[mode];
              const active = modes.includes(mode);
              return (
                <button
                  key={mode}
                  onClick={() => toggleMode(mode)}
                  aria-pressed={active}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                    active ? "bg-sky-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Icon className="size-4" aria-hidden />
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        {network.isError && (
          <p className="pointer-events-auto rounded-xl bg-red-50 p-3 text-sm text-red-700">
            No se pudo cargar la red de {CONNECTORS[region].label}.
          </p>
        )}
        {network.data && <RoutePlanner bundle={network.data} />}
        {network.data && <DetailPanel bundle={network.data} />}
      </div>

      <p className="absolute bottom-1 left-2 z-10 rounded bg-white/80 px-1.5 text-[10px] text-slate-500">
        Datos de ejemplo · no usar para viajar
      </p>
    </main>
  );
}
