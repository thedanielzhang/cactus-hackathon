/**
 * WS-15 routes manifest — documentation only (per test-plan §"Mock
 * contract"). WS-16 dashboard link-backs read these constants so the
 * URL strings stay in sync if WS-15 ever renames a route.
 *
 * NOT a wire contract; not tested.
 */

export const DESKTOP_ROUTES = {
  contacts: "/contacts",
  tools: "/tools",
  call: (callId: string) => `/call/${encodeURIComponent(callId)}`,
} as const;

export type DesktopRoutes = typeof DESKTOP_ROUTES;
