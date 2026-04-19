/**
 * WS-15 §C-1 — `/infer/stt/ws` frame shapes.
 *
 * Pinned by `@cactus/api-types/infer` (`SttResponseSchema`) and the
 * locally-built `buildSttOpenFrame`. WS-07 owns the wire contract; we
 * only assert that what WS-15 produces / consumes parses cleanly.
 */

import { describe, expect, it } from "vitest";
import { SttResponseSchema } from "@cactus/api-types/infer";
import {
  CHUNKER_CHUNK_SAMPLES,
  buildSttOpenFrame,
  chunkPcm,
  emptyChunkerState,
} from "../../src/lib/audio/audioWorkletStub";

describe("stt-client contract (C-1)", () => {
  it("client OPEN frame has the four pinned fields", () => {
    const open = buildSttOpenFrame({
      callId: "call_123",
      speaker: "self",
      streamId: "call_123-self-1",
    });
    expect(open).toEqual({
      call_id: "call_123",
      speaker: "self",
      stream_id: "call_123-self-1",
      sample_rate: 16000,
    });
  });

  it("PCM frames are 16000 bytes Int16 (8000 samples * 2)", () => {
    // Feed 0.5s of synthetic input -> exactly one frame.
    const N = 24000;
    const sine = new Float32Array(N);
    for (let i = 0; i < N; i++) sine[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    const { emit } = chunkPcm(sine, emptyChunkerState());
    expect(emit).not.toBeNull();
    expect(emit!.length).toBe(CHUNKER_CHUNK_SAMPLES);
    expect(emit!.byteLength).toBe(CHUNKER_CHUNK_SAMPLES * 2);
    expect(emit!.byteLength).toBe(16000);
  });

  it("server response Zod-parses (partial + finalized shapes)", () => {
    const partial = SttResponseSchema.parse({
      confirmed: "I need 15 pounds",
      pending: " of salmon",
      confidence: 0.42,
    });
    expect(partial.pending).toBe(" of salmon");

    const finalized = SttResponseSchema.parse({
      confirmed: "I need 15 pounds of salmon.",
      pending: "",
      confidence: 0.99,
    });
    expect(finalized.confirmed).toBe("I need 15 pounds of salmon.");
  });

  it("server response missing required field throws", () => {
    expect(() =>
      SttResponseSchema.parse({ confirmed: "x", confidence: 1 }),
    ).toThrow();
  });
});
