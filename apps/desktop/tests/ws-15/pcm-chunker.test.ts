/**
 * WS-15 §U-4 — PCM chunker (downsample 48k Float32 -> 16k Int16,
 * 8000-sample frame).
 */
import { describe, expect, it } from "vitest";
import {
  CHUNKER_CHUNK_SAMPLES,
  CHUNKER_INPUT_SAMPLE_RATE,
  CHUNKER_OUTPUT_SAMPLE_RATE,
  chunkPcm,
  emptyChunkerState,
} from "../../src/lib/audio/audioWorkletStub";

describe("chunkPcm (U-4)", () => {
  it("downsamples 48k Float32 -> 16k Int16 in 3:1 ratio", () => {
    // 0.5s @ 48k = 24000 input samples -> exactly one 8000-sample frame.
    const N = 24000;
    const sine = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      sine[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / CHUNKER_INPUT_SAMPLE_RATE);
    }
    const { emit, frames, nextState } = chunkPcm(sine, emptyChunkerState());
    expect(emit).not.toBeNull();
    expect(frames.length).toBe(1);
    expect(emit!.length).toBe(CHUNKER_CHUNK_SAMPLES);
    expect(nextState.pendingLen).toBe(0);
    expect(nextState.residualFloat32.length).toBe(0);
  });

  it("clamps Float32 -> Int16 boundaries (incl. out-of-range)", () => {
    // Build 24000 input samples whose downsampled stream alternates
    // through the boundary set [-1, -0.5, 0, 0.5, 1, -1.5, 1.5].
    const probe = [-1.0, -0.5, 0.0, 0.5, 1.0, -1.5, 1.5];
    const N = 24000;
    const input = new Float32Array(N);
    // After downsample (every 3rd sample), each output position i picks
    // input[i*3]. So set those positions to the probe values cycling.
    const outLen = N / 3;
    for (let i = 0; i < outLen; i++) {
      input[i * 3] = probe[i % probe.length] ?? 0;
    }
    const { frames } = chunkPcm(input, emptyChunkerState());
    const f = frames[0]!;
    // First 7 output samples should be the probe values, post-clamp.
    expect(f[0]).toBe(-32767);
    expect(f[1]).toBe(Math.round(-0.5 * 32767));
    expect(f[2]).toBe(0);
    expect(f[3]).toBe(Math.round(0.5 * 32767));
    expect(f[4]).toBe(32767);
    expect(f[5]).toBe(-32767); // clamped from -1.5
    expect(f[6]).toBe(32767); // clamped from +1.5
  });

  it("buffers 7999 Int16 samples without emit, emits on 8000th", () => {
    // 7999 output samples -> 7999 * 3 = 23997 input samples.
    const first = new Float32Array(23997).fill(0.1);
    const r1 = chunkPcm(first, emptyChunkerState());
    expect(r1.emit).toBeNull();
    expect(r1.frames.length).toBe(0);
    expect(r1.nextState.pendingLen).toBe(7999);

    // Next call: feed 1 output sample worth (3 input samples) -> 8000.
    const second = new Float32Array(3).fill(0.2);
    const r2 = chunkPcm(second, r1.nextState);
    expect(r2.emit).not.toBeNull();
    expect(r2.frames.length).toBe(1);
    expect(r2.emit!.length).toBe(CHUNKER_CHUNK_SAMPLES);
    expect(r2.nextState.pendingLen).toBe(0);
  });

  it("backpressure: 3 chunks worth of input emits 3 frames in one call", () => {
    // 3 * 8000 output samples -> 3 * 24000 input samples.
    const N = 3 * 24000;
    const sine = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      sine[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / CHUNKER_INPUT_SAMPLE_RATE);
    }
    const { frames } = chunkPcm(sine, emptyChunkerState());
    expect(frames.length).toBe(3);
    const totalEmittedSamples = frames.reduce((s, f) => s + f.length, 0);
    expect(totalEmittedSamples).toBe(3 * CHUNKER_CHUNK_SAMPLES);
  });

  it("residual handling: 47-sample input carries 47 residual to next call", () => {
    const r1 = chunkPcm(new Float32Array(47).fill(0.1), emptyChunkerState());
    expect(r1.frames.length).toBe(0);
    // 47 / 3 = 15 consumable + 2 residual; the consumable yields 15 Int16 samples.
    expect(r1.nextState.residualFloat32.length).toBe(2);
    expect(r1.nextState.pendingLen).toBe(15);
  });

  it("output rate is 16000 (constant pinned)", () => {
    expect(CHUNKER_OUTPUT_SAMPLE_RATE).toBe(16000);
    expect(CHUNKER_INPUT_SAMPLE_RATE).toBe(48000);
    expect(CHUNKER_CHUNK_SAMPLES).toBe(8000);
  });
});
