import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import Providers from "@/components/Providers";
import ServiceWorker from "@/components/ServiceWorker";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "TransportAPP: subte, tren y colectivos",
  description: "Transporte público multimodal en AMBA, La Plata y Córdoba.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    // iOS ignores SVG icons and uses this PNG for the home-screen shortcut.
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0284c7",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es-AR">
      <body className={`${geistSans.variable} antialiased`}>
        <Providers>{children}</Providers>
        <ServiceWorker />
      </body>
    </html>
  );
}
