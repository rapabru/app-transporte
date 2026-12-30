import type { Metadata } from "next";

export const metadata: Metadata = { title: "Moderación de reportes · TransportAPP" };

export default function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
