import type { Metadata } from "next";
import type { ReactNode } from "react";

// The page itself is a client component, which cannot export metadata, so the
// "keep out of search results" instruction lives in this layout.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AdminReportsLayout({ children }: { children: ReactNode }) {
  return children;
}
