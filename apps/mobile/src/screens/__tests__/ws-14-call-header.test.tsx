/**
 * WS-14 unit tests — R-17 In-call header slice.
 *
 * Pinned by `test-plan-design-ws-14.md` §Unit tests → In-call screen
 * header. Pure <CallHeader /> slice — duration ticker + hang-up button
 * + accessibility.
 */
import React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { CallHeader, formatDuration } from "../incall/CallHeader";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CallHeader (R-17)", () => {
  test("renders peer display name", () => {
    const { getByTestId } = render(
      <CallHeader peerDisplayName="Bob Salmon" onHangup={() => {}} />,
    );
    expect(getByTestId("call-peer-name").textContent).toBe("Bob Salmon");
  });

  test("duration starts at 00:00", () => {
    vi.useFakeTimers();
    const start = Date.now();
    const { getByTestId } = render(
      <CallHeader peerDisplayName="Bob" callStartedAt={start} onHangup={() => {}} />,
    );
    expect(getByTestId("call-duration").textContent).toContain("00:00");
  });

  test("duration ticks to 01:05 after 65s", () => {
    vi.useFakeTimers();
    const start = 1_000_000_000_000;
    vi.setSystemTime(start);
    const { getByTestId } = render(
      <CallHeader
        peerDisplayName="Bob"
        callStartedAt={start}
        onHangup={() => {}}
      />,
    );
    // advanceTimersByTime advances the fake clock AND fires the
    // setInterval — Date.now() inside the interval callback will
    // see the final virtual time after 65s has elapsed.
    act(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(getByTestId("call-duration").textContent).toContain("01:05");
  });

  test("formatDuration pads single-digit minutes and seconds", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(9)).toBe("00:09");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(600)).toBe("10:00");
    expect(formatDuration(-10)).toBe("00:00");
  });

  test("hang-up button present with accessibility", () => {
    const { getByTestId } = render(
      <CallHeader peerDisplayName="Bob" onHangup={() => {}} />,
    );
    const btn = getByTestId("hangup-button");
    expect(btn).toBeInTheDocument();
    expect(btn.getAttribute("aria-label")).toBe("Hang up");
    expect(btn.getAttribute("role")).toBe("button");
  });

  test("hang-up fires callback exactly once per press", () => {
    const onHangup = vi.fn();
    const { getByTestId } = render(
      <CallHeader peerDisplayName="Bob" onHangup={onHangup} />,
    );
    fireEvent.click(getByTestId("hangup-button"));
    expect(onHangup).toHaveBeenCalledTimes(1);
  });
});
