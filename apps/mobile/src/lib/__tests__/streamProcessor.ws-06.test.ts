/**
 * WS-06 unit tests — `makeStreamProcessor` (R-24).
 *
 * Covers test-plan-design-ws-06.md §U-1.1..U-1.4. No real Cactus STT
 * is constructed; tests inject a fake `SttHandle` per §A-5.
 */
import { describe, it, expect, vi } from "vitest";
import {
  makeStreamProcessor,
  type SttConfirmedSegment,
  type SttHandle,
} from "../streamProcessor.js";

function makeFakeStt(opts?: {
  pushFrameDelayMs?: number;
  manualResolveQueue?: (() => void)[];
}): SttHandle & {
  emitConfirmed: (seg: SttConfirmedSegment) => void;
  pushFrameCalls: number;
  stopCalls: number;
} {
  let confirmedListener: ((seg: SttConfirmedSegment) => void) | null = null;
  const handle = {
    pushFrameCalls: 0,
    stopCalls: 0,
    pushFrame: vi.fn(async (_frame: number[] | Int16Array) => {
      handle.pushFrameCalls += 1;
      if (opts?.manualResolveQueue) {
        return new Promise<void>((resolve) => {
          opts.manualResolveQueue!.push(resolve);
        });
      }
      if (opts?.pushFrameDelayMs && opts.pushFrameDelayMs > 0) {
        await new Promise((r) => setTimeout(r, opts.pushFrameDelayMs));
      }
    }),
    onConfirmed: (listener: (seg: SttConfirmedSegment) => void) => {
      confirmedListener = listener;
      return () => {
        confirmedListener = null;
      };
    },
    stop: vi.fn(() => {
      handle.stopCalls += 1;
    }),
    emitConfirmed: (seg: SttConfirmedSegment) => {
      confirmedListener?.(seg);
    },
  };
  return handle;
}

describe("WS-06 / R-24 makeStreamProcessor", () => {
  it("U-1.1 queues frames under backpressure, drains on resolve", async () => {
    const manualResolveQueue: (() => void)[] = [];
    const stt = makeFakeStt({ manualResolveQueue });
    const proc = makeStreamProcessor({
      sttRef: stt,
      speakerLabel: "self",
      onConfirmedDelta: () => {},
    });

    // Push 20 frames synchronously.
    for (let i = 0; i < 20; i++) {
      proc.onMicrophoneData([i, i + 1, i + 2]);
    }
    // First pushFrame is in-flight (awaiting manual resolve); the rest
    // are queued. Allow microtasks to settle first.
    await Promise.resolve();
    expect(proc._chunkQueueLength).toBeGreaterThan(0);
    expect(stt.pushFrameCalls).toBe(1);

    // Resolve all 20 in order.
    while (manualResolveQueue.length > 0 || stt.pushFrameCalls < 20) {
      const resolve = manualResolveQueue.shift();
      resolve?.();
      // Yield so the drain loop schedules the next pushFrame.
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(stt.pushFrameCalls).toBe(20);
    expect(proc._chunkQueueLength).toBe(0);
  });

  it("U-1.2 stamps speakerLabel and forwards Date timestamps", () => {
    const stt = makeFakeStt();
    const captured: unknown[] = [];
    const proc = makeStreamProcessor({
      sttRef: stt,
      speakerLabel: "self",
      onConfirmedDelta: (d) => captured.push(d),
    });
    const ts_started = new Date("2026-04-19T17:00:00Z");
    const ts_ended = new Date("2026-04-19T17:00:02.4Z");
    stt.emitConfirmed({ text: "I need salmon", ts_started, ts_ended });
    expect(captured).toEqual([
      { speaker: "self", text: "I need salmon", ts_started, ts_ended },
    ]);
    expect((captured[0] as { ts_started: Date }).ts_started).toBeInstanceOf(Date);
    proc.stop();
  });

  it("U-1.3 empty confirmed delta is a no-op", () => {
    const stt = makeFakeStt();
    const onDelta = vi.fn();
    makeStreamProcessor({
      sttRef: stt,
      speakerLabel: "self",
      onConfirmedDelta: onDelta,
    });
    stt.emitConfirmed({
      text: "",
      ts_started: new Date(),
      ts_ended: new Date(),
    });
    expect(onDelta).not.toHaveBeenCalled();
  });

  it("U-1.4 stop tears down and gates further onMicrophoneData", () => {
    const stt = makeFakeStt();
    const proc = makeStreamProcessor({
      sttRef: stt,
      speakerLabel: "self",
      onConfirmedDelta: () => {},
    });
    proc.stop();
    expect(stt.stopCalls).toBe(1);
    proc.onMicrophoneData([1, 2, 3]);
    proc.onMicrophoneData([4, 5, 6]);
    // Stop is idempotent.
    proc.stop();
    expect(stt.stopCalls).toBe(1);
    // No frames forwarded after stop.
    expect(stt.pushFrameCalls).toBe(0);
  });
});
