/**
 * WS-15 landing page. Redirects to /contacts per the PRD R-18 flow
 * (iOS/Desktop parity: home = Contacts screen).
 *
 * Server component — `redirect` runs on the server at request time; no
 * `"use client"` directive. Phase 1.2 may replace with an auth-gated
 * landing if we add auth, but per PRD §6 "Real auth" is out of scope
 * for the MVP.
 */

import { redirect } from "next/navigation";

export default function HomePage(): never {
  redirect("/contacts");
}
