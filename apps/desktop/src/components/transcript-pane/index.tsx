"use client";

/**
 * `<TranscriptPane>` — renders `DispatcherState.utterances` as the
 * scrolling transcript region of the in-call screen (WS-15, R-18).
 *
 * Test-plan §U-5 anchors:
 *   - Empty state -> placeholder.
 *   - `data-speaker` (`self`/`peer`) + `data-confirmed` ("true"/"false")
 *     attributes for DOM queries.
 *   - Self utterances align right; peer left.
 *   - Pending utterances render at `opacity:0.5`.
 *   - Sort order: monotonic by `ts_started`.
 *   - Stick-to-bottom scroll behaviour on append.
 *   - Compile-time pin against `@cactus/dispatcher`'s `DispatcherState`
 *     so a WS-09 rename trips this file.
 */

import { useEffect, useRef, useState } from "react";
import type { DispatcherState } from "@cactus/dispatcher";

/**
 * Anything dispatcher-shaped works — both the real `Dispatcher` and the
 * `createMockDispatcher` test-utils handle satisfy this. We keep the
 * prop contract narrow on purpose: the pane only reads `utterances`,
 * never mutates dispatcher state.
 */
export interface TranscriptPaneProps {
  dispatcher: {
    getSnapshot(): DispatcherState;
    subscribe(listener: () => void): () => void;
  };
}

/**
 * Sort utterances by `(ts_started, originalIndex)`. The original-index
 * tiebreaker makes the sort stable so render output is deterministic
 * even if two utterances share a timestamp.
 */
function sortUtterances(
  utterances: DispatcherState["utterances"],
): DispatcherState["utterances"] {
  return utterances
    .map((u, i) => ({ u, i }))
    .sort((a, b) =>
      a.u.ts_started === b.u.ts_started
        ? a.i - b.i
        : a.u.ts_started < b.u.ts_started
          ? -1
          : 1,
    )
    .map(({ u }) => u);
}

export function TranscriptPane({
  dispatcher,
}: TranscriptPaneProps): JSX.Element {
  // Re-render whenever the dispatcher notifies a state change.
  const [, setTick] = useState(0);
  useEffect(() => {
    return dispatcher.subscribe(() => {
      setTick((n) => n + 1);
    });
  }, [dispatcher]);

  const snapshot = dispatcher.getSnapshot();
  const sorted = sortUtterances(snapshot.utterances);

  // Stick-to-bottom: scroll the container to its scrollHeight whenever
  // the utterance count changes. Captured via ref so `scrollTop` can be
  // read by Playwright via `page.evaluate` if needed.
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [sorted.length]);

  if (sorted.length === 0) {
    return (
      <section
        ref={scrollerRef}
        data-testid="transcript-pane"
        style={{ flex: 1, overflow: "auto", padding: 16 }}
      >
        <h2 style={{ fontSize: 14, color: "#888", margin: 0 }}>Transcript</h2>
        <p data-testid="transcript-empty" style={{ color: "#aaa" }}>
          (waiting for speech)
        </p>
      </section>
    );
  }

  return (
    <section
      ref={scrollerRef}
      data-testid="transcript-pane"
      style={{ flex: 1, overflow: "auto", padding: 16 }}
    >
      <h2 style={{ fontSize: 14, color: "#888", margin: 0 }}>Transcript</h2>
      {sorted.map((u, i) => (
        <div
          key={`${u.ts_started}-${i}`}
          data-testid="transcript-row"
          data-speaker={u.speaker}
          data-confirmed={String(u.confirmed)}
          data-align={u.speaker === "self" ? "right" : "left"}
          data-ts-started={u.ts_started}
          style={{
            margin: "6px 0",
            textAlign: u.speaker === "self" ? "right" : "left",
            opacity: u.confirmed ? 1 : 0.5,
          }}
        >
          <span style={{ fontSize: 11, color: "#888" }}>{u.speaker}:</span>{" "}
          {u.text}
        </div>
      ))}
    </section>
  );
}

export default TranscriptPane;
