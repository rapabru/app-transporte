"use client";

import { TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { CONNECTORS } from "@/lib/connectors";
import type { NetworkBundle } from "@/lib/model/types";
import { DEFAULT_TIMEZONE, describeValidity, todayInZone } from "@/lib/pwa/validity";

/** A tab left open past midnight must notice that the timetable expired, so re-check every minute. */
function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Warns when the loaded timetable has expired, has not started yet or has an unknown validity, and about the lines it lacks. */
export default function FeedValidityBanner({ bundle }: { bundle: NetworkBundle | undefined }) {
  const now = useNow();
  if (!bundle) return null;

  // Service days belong to the agency's zone, not to wherever the device happens to be.
  const timeZone = bundle.agencies[0]?.timezone ?? DEFAULT_TIMEZONE;
  const message = [!bundle.noTimetable && describeValidity(bundle.validity, todayInZone(now, timeZone)), !bundle.sample && CONNECTORS[bundle.region].coverageNote]
    .filter(Boolean)
    .join(" ");
  if (!message) return null;

  return (
    <p
      role="status"
      className="pointer-events-auto flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 shadow ring-1 ring-amber-200"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </p>
  );
}
