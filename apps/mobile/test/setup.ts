/**
 * Vitest setup for `@cactus/mobile`.
 *
 * - Wires `@testing-library/jest-dom` matchers (`toBeInTheDocument`,
 *   `toHaveTextContent`, etc.) into vitest's `expect`.
 * - Resets the expo-router navigation log + msw handlers between tests.
 *
 * Tests under `src/lib/__tests__` and `src/agent/__tests__` (WS-06,
 * WS-10) don't render React; the matchers / DOM teardown is harmless
 * for them.
 */

import { afterEach, expect } from "vitest";
import * as matchers from "@testing-library/jest-dom/matchers";
import { cleanup } from "@testing-library/react";
import { __resetRouter } from "./__shims__/expo-router";

expect.extend(matchers);

afterEach(() => {
  cleanup();
  __resetRouter();
});
