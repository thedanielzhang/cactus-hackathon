/**
 * WS-15 AudioWorkletProcessor — PCM chunker for /infer/stt/ws.
 *
 * Mirrors the pure-TS `chunkPcm` in `src/lib/audio/audioWorkletStub.ts`
 * §U-4 (test-plan-design-ws-15.md). The TS version is unit-tested with
 * golden SHA-256 hashes; this worklet implements the same algorithm so
 * the byte-exact pipeline runs in Chromium's AudioWorkletGlobalScope
 * where `AudioContext` won't let us `import` ES modules that reference
 * DOM globals.
 *
 * Contract (pinned by WS-07's `/infer/stt/ws`):
 *   input:  Float32 @ 48000 Hz (the AudioContext's default sampleRate).
 *   output: Int16 @ 16000 Hz, 8000 samples (= 500 ms) per `postMessage`.
 *
 * Registered under the name "pcm-chunker" via `registerProcessor`; the
 * host wires this up with `new AudioWorkletNode(ctx, "pcm-chunker")`.
 */

const INPUT_SAMPLE_RATE = 48000;
const OUTPUT_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 8000; // 500 ms @ 16 kHz
const DOWNSAMPLE_RATIO = INPUT_SAMPLE_RATE / OUTPUT_SAMPLE_RATE; // 3

function floatToInt16(sample) {
  if (!Number.isFinite(sample)) return 0;
  const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
  return Math.round(clamped * 32767);
}

class PcmChunkerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    /** Float32 samples carried over from the previous process() tick. */
    this.residualFloat32 = new Float32Array(0);
    /** Int16 16 kHz samples accumulated toward the next 8000-sample emit. */
    this.pendingInt16 = new Int16Array(0);
  }

  process(inputs /*, outputs, parameters */) {
    // Chromium passes inputs as [channel0Float32Array, ...]; we read
    // channel 0 only (mic is mono). If disconnected or silent, bail.
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    // 1. Stitch residual + new input.
    let combined;
    if (this.residualFloat32.length === 0) {
      combined = ch0;
    } else {
      combined = new Float32Array(this.residualFloat32.length + ch0.length);
      combined.set(this.residualFloat32, 0);
      combined.set(ch0, this.residualFloat32.length);
    }

    // 2. Downsample only the integer-aligned prefix; carry remainder.
    const consumableLen =
      Math.floor(combined.length / DOWNSAMPLE_RATIO) * DOWNSAMPLE_RATIO;
    this.residualFloat32 = combined.slice(consumableLen);

    const outLen = consumableLen / DOWNSAMPLE_RATIO;
    const downsampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      downsampled[i] = combined[i * DOWNSAMPLE_RATIO];
    }

    // 3. Float32 -> Int16 into the pending accumulator.
    const totalLen = this.pendingInt16.length + downsampled.length;
    const acc = new Int16Array(totalLen);
    acc.set(this.pendingInt16, 0);
    for (let i = 0; i < downsampled.length; i++) {
      acc[this.pendingInt16.length + i] = floatToInt16(downsampled[i]);
    }

    // 4. Emit every complete CHUNK_SAMPLES frame.
    let cursor = 0;
    while (totalLen - cursor >= CHUNK_SAMPLES) {
      // Slice copies into a standalone ArrayBuffer; postMessage can
      // then (optionally) transfer ownership for zero-copy. We post
      // the Int16Array plain — the host reads `ev.data` as Int16Array.
      const frame = acc.slice(cursor, cursor + CHUNK_SAMPLES);
      this.port.postMessage(frame);
      cursor += CHUNK_SAMPLES;
    }
    this.pendingInt16 = acc.slice(cursor);

    // Keep the processor alive.
    return true;
  }
}

registerProcessor("pcm-chunker", PcmChunkerProcessor);
