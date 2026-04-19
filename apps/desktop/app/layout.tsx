/**
 * WS-15 Desktop parity client — Next.js 15 App Router root layout.
 *
 * DEC-027 remediation: mounts the TanStack Query provider so every
 * page under `app/` can call `useQuery(...)` without per-page wiring.
 * The `QueryProvider` is itself a `"use client"` component; colocating
 * it here keeps the root layout server-friendly.
 */

import type { ReactNode } from "react";
import { QueryProvider } from "../src/lib/query/provider";

export const metadata = {
  title: "Cactus Desktop",
  description: "WS-15 desktop parity client (Next.js 15, App Router).",
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif" }}>
        <QueryProvider>{children}</QueryProvider>
      </body>
    </html>
  );
}
