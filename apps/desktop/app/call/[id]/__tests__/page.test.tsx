/**
 * WS-15 §U-3 — /call/[id] page skeleton regions.
 *
 * Hack-friendly subset: mounts the page with `?mock=1` so the WebRTC
 * transport path routes through `createPeerMock` (the real `createPeer`
 * throws in jsdom because RTCPeerConnection is not polyfilled). Asserts
 * the three `data-testid` regions render and hang-up routes back to
 * `/contacts`.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useParams: () => ({ id: "test-call" }),
  useSearchParams: () => new URLSearchParams("?mock=1"),
}));

import CallPage from "../page";

describe("CallPage (U-3)", () => {
  it("renders call-header, transcript-pane, tool-panel regions", async () => {
    render(<CallPage />);
    await waitFor(() => {
      expect(screen.getByTestId("call-header")).toBeInTheDocument();
    });
    expect(screen.getByTestId("transcript-pane")).toBeInTheDocument();
    expect(screen.getByTestId("tool-panel")).toBeInTheDocument();
  });

  it("hang-up button navigates back to /contacts", async () => {
    pushMock.mockClear();
    render(<CallPage />);
    const hangup = await screen.findByTestId("hangup-button");
    fireEvent.click(hangup);
    expect(pushMock).toHaveBeenCalledWith("/contacts");
  });

  it("surfaces __debug.peer on window for Playwright acceptance tests", async () => {
    render(<CallPage />);
    await waitFor(() => {
      const dbg = (window as unknown as { __debug?: { peer?: unknown } }).__debug;
      expect(dbg).toBeDefined();
      expect(dbg!.peer).toBeDefined();
    });
  });
});
