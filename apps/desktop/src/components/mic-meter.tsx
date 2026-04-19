"use client";

import { useEffect, useRef, useState } from "react";

interface MicMeterProps {
  stream: MediaStream | null;
}

export function MicMeter({ stream }: MicMeterProps): JSX.Element {
  const [level, setLevel] = useState(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!stream) return;
    if (stream.getAudioTracks().length === 0) return;

    const AudioCtxCtor =
      (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return;

    const ctx = new AudioCtxCtor();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);

    const tick = (): void => {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i]!;
      const avg = sum / data.length;
      setLevel(Math.min(100, Math.round((avg / 255) * 140)));
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      try {
        src.disconnect();
      } catch {
        // source may already be disconnected
      }
      void ctx.close().catch(() => {});
    };
  }, [stream]);

  return (
    <div
      data-testid="mic-meter"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "6px 12px",
        fontSize: 12,
        color: "#555",
      }}
    >
      <span>Mic</span>
      <div
        style={{
          flex: 1,
          height: 8,
          background: "#eee",
          borderRadius: 4,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${level}%`,
            height: "100%",
            background: level > 60 ? "#e33" : level > 20 ? "#3a3" : "#999",
            transition: "width 60ms linear",
          }}
        />
      </div>
      <span style={{ width: 28, textAlign: "right" }}>{level}</span>
    </div>
  );
}
