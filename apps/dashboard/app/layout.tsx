// WS-16 root layout. Mocks-only scaffold.
// Phase 1.2: add TanStack QueryClientProvider, shadcn theme, Tailwind globals, sonner <Toaster/>.

import type { ReactNode } from "react";

export const metadata = {
  title: "Cactus Dashboard",
  description: "Admin dashboard for Cactus voice agents (WS-16).",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div data-testid="dashboard-root">{children}</div>
      </body>
    </html>
  );
}
