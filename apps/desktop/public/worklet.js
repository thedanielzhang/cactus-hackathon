/**
 * WS-15 worklet.js — re-exports the canonical PCM chunker.
 *
 * The canonical path is `/worklets/pcm-chunker.js` (referenced by
 * `src/lib/audio/audioWorkletStub.ts`). This `/worklet.js` exists
 * because DEC-027 remediation named `public/worklet.js` as the target
 * path; loading either URL registers the same `pcm-chunker` processor.
 *
 * AudioWorklet modules cannot `import` ESM in Chromium's
 * AudioWorkletGlobalScope (spec limitation), so we inline the
 * identical body here rather than using a redirect.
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
    this.residualFloat32 = new Float32Array(0);
    this.pendingInt16 = new Int16Array(0);
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    let combined;
    if (this.residualFloat32.length === 0) {
      combined = ch0;
    } else {
      combined = new Float32Array(this.residualFloat32.length + ch0.length);
      combined.set(this.residualFloat32, 0);
      combined.set(ch0, this.residualFloat32.length);
    }

    const consumableLen =
      Math.floor(combined.length / DOWNSAMPLE_RATIO) * DOWNSAMPLE_RATIO;
    this.residualFloat32 = combined.slice(consumableLen);

    const outLen = consumableLen / DOWNSAMPLE_RATIO;
    const downsampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      downsampled[i] = combined[i * DOWNSAMPLE_RATIO];
    }

    const totalLen = this.pendingInt16.length + downsampled.length;
    const acc = new Int16Array(totalLen);
    acc.set(this.pendingInt16, 0);
    for (let i = 0; i < downsampled.length; i++) {
      acc[this.pendingInt16.length + i] = floatToInt16(downsampled[i]);
    }

    let cursor = 0;
    while (totalLen - cursor >= CHUNK_SAMPLES) {
      const frame = acc.slice(cursor, cursor + CHUNK_SAMPLES);
      this.port.postMessage(frame);
      cursor += CHUNK_SAMPLES;
    }
    this.pendingInt16 = acc.slice(cursor);

    return true;
  }
}

registerProcessor("pcm-chunker", PcmChunkerProcessor);
