"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

// Failures while the device is offline are not transient: report them instead of waiting for a retry.
const retryOnline = (failureCount: number) => failureCount < 1 && (typeof navigator === "undefined" || navigator.onLine);

export default function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // The service worker answers from its cache when there is no connection. The default
            // "online" mode would pause every query while navigator.onLine is false and never ask it.
            networkMode: "offlineFirst",
            retry: retryOnline,
          },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
