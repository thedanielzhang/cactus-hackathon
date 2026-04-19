"""WAV → Int16 PCM helpers + frame chunker for WS-07's STT tests.

The autonomous test path (`test-plan-design-ws-07.md` §"Autonomy notes")
requires no human, no mic, and no platform-specific media stack. We
use Python's stdlib `wave` module + `audioop` (Python 3.11) for
resampling so the suite runs on a fresh checkout with zero pip extras.

Public API:
- `wav_to_int16_pcm(path, target_sr=16_000, mono=True) -> bytes`
  Reads a WAV file (any common bit-depth or sample rate), resamples
  to `target_sr`, downmixes to mono if requested, returns Int16-LE
  PCM bytes. Sample rate metadata is discarded — callers must agree
  out-of-band on the rate (16 kHz for `/infer/stt/ws`).

- `chunk_pcm(pcm, frame_samples=8_000) -> list[bytes]`
  Slices a PCM buffer into fixed-size frames; the final frame is
  zero-padded to `frame_samples` samples (16_000 bytes of Int16 PCM).
  Default `frame_samples=8_000` = 500 ms @ 16 kHz, matching the
  desktop AudioWorkletNode default.

- `synthesize_silent_wav(path, *, duration_s=2.0, sample_rate=16_000)`
  Writes a small silent WAV to `path` if it doesn't exist. Used by
  the test conftest to lazily create the salmon fixture without
  committing a binary blob.

Audio format determinism:
- Output is always Int16 little-endian. PCM16LE is the contract for
  `/infer/stt/ws` (per R-25). The first sample's first two bytes
  encode the LSB then MSB.
"""

from __future__ import annotations

import audioop
import wave
from pathlib import Path
from typing import Iterable


__all__ = [
    "chunk_pcm",
    "synthesize_silent_wav",
    "wav_to_int16_pcm",
]


def wav_to_int16_pcm(
    path: str | Path,
    *,
    target_sr: int = 16_000,
    mono: bool = True,
) -> bytes:
    """Read a WAV file and return Int16-LE PCM bytes.

    Resamples to `target_sr` if necessary; downmixes to mono if
    requested. Supports 8/16/24/32-bit PCM input WAVs.

    Raises ValueError on non-PCM (compressed) WAVs — out of scope for
    the hackathon harness.
    """
    with wave.open(str(path), "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        n_frames = wf.getnframes()
        frames = wf.readframes(n_frames)

    # Convert to 16-bit width if needed.
    if sampwidth != 2:
        frames = audioop.lin2lin(frames, sampwidth, 2)
        sampwidth = 2

    # Downmix to mono if requested.
    if mono and n_channels == 2:
        frames = audioop.tomono(frames, sampwidth, 0.5, 0.5)
        n_channels = 1
    elif mono and n_channels not in (1, 2):
        raise ValueError(f"unsupported channel count for mono downmix: {n_channels}")

    # Resample if necessary. `audioop.ratecv` is stdlib; result quality
    # is fine for the salmon fixture (we only assert on confirmed
    # transcript presence, not pristine audio).
    if framerate != target_sr:
        converted, _state = audioop.ratecv(
            frames, sampwidth, n_channels, framerate, target_sr, None
        )
        frames = converted

    return frames


def chunk_pcm(pcm: bytes, *, frame_samples: int = 8_000) -> list[bytes]:
    """Slice `pcm` into Int16 frames of exactly `frame_samples` samples each.

    Each frame is `frame_samples * 2` bytes (PCM16LE). The final frame
    is zero-padded to a full frame so the consumer always sees
    fixed-size buffers — this matches the AudioWorkletNode wire
    contract on the desktop client (the worklet flushes 8_000-sample
    buffers; partial buffers at end-of-stream are zero-padded by the
    worklet itself).

    `frame_samples=8_000` = 500 ms @ 16 kHz.
    """
    if frame_samples <= 0:
        raise ValueError(f"frame_samples must be positive (got {frame_samples})")
    bytes_per_frame = frame_samples * 2  # Int16 = 2 bytes/sample.
    out: list[bytes] = []
    for off in range(0, len(pcm), bytes_per_frame):
        frame = pcm[off : off + bytes_per_frame]
        if len(frame) < bytes_per_frame:
            frame = frame + b"\x00" * (bytes_per_frame - len(frame))
        out.append(frame)
    return out


def synthesize_silent_wav(
    path: str | Path,
    *,
    duration_s: float = 2.0,
    sample_rate: int = 16_000,
) -> Path:
    """Write a small silent 16-bit mono PCM WAV to `path`.

    Used by the test fixture-loader to lazily materialise
    `cloud_server/tests/fixtures/audio/salmon_15_pounds.wav` without
    committing a binary blob — the streaming-STT tests don't need
    audible content because the engine they exercise is the
    deterministic stub (which advances on chunk count, not content).

    Returns the resolved `Path`.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    n_frames = int(duration_s * sample_rate)
    silence = b"\x00\x00" * n_frames
    with wave.open(str(target), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(silence)
    return target
