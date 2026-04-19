"use client";

/**
 * `<CallHeader>` — top region of the in-call screen.
 *
 * Test-plan §U-3 anchors:
 *   - `data-testid="call-header"` region.
 *   - "Calling..." label until ICE connected, then peer name + timer.
 *   - Hang-up button calls `onHangup`.
 *   - `data-testid="topic-label"` element renders the active
 *     `topic_changed.label` (A-CP2 assertion 6).
 */

import { useEffect, useState } from "react";
import type { DispatcherState } from "@cactus/dispatcher";

export interface CallHeaderProps {
  callId: string;
  peerName?: string;
  connected: boolean;
  onHangup: () => void;
  /**
   * Optional dispatcher subscription so the header can render the
   * active topic label. If omitted, the topic-label element renders
   * with empty text (still present for the A-CP2 selector to attach to
   * before any topic_changed event arrives).
   */
  dispatcher?: {
    getSnapshot(): DispatcherState;
    subscribe(listener: () => void): () => void;
  };
}

export function CallHeader({
  callId,
  peerName,
  connected,
  onHangup,
  dispatcher,
}: CallHeaderProps): JSX.Element {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!dispatcher) return;
    return dispatcher.subscribe(() => setTick((n) => n + 1));
  }, [dispatcher]);

  const topicLabel = dispatcher?.getSnapshot().topic?.label ?? "";

  return (
    <header
      data-testid="call-header"
      style={{
        padding: 16,
        borderBottom: "1px solid #eee",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
      }}
    >
      <div>
        <div data-testid="call-peer-name" style={{ fontWeight: 600 }}>
          {connected ? (peerName ?? `Call: ${callId}`) : "Calling..."}
        </div>
        <div
          data-testid="topic-label"
          style={{ color: "#888", fontSize: 12 }}
        >
          {topicLabel}
        </div>
      </div>
      <button
        data-testid="hangup-button"
        onClick={onHangup}
        style={{
          background: "#c62828",
          color: "white",
          border: "none",
          padding: "8px 16px",
          borderRadius: 4,
          cursor: "pointer",
        }}
      >
        Hang up
      </button>
    </header>
  );
}

export default CallHeader;
