/**
 * roundtrip.ts — read envelope JSON on stdin, parse via Zod, re-emit as
 * canonical JSON (sort_keys, compact separators) on stdout.
 *
 * Invoked from `cloud_server/tests/test_schemas_round_trip.py` to
 * verify byte-identical round-trip across Python ↔ TS. Deterministic:
 * same input → same output, no clock, no random, no I/O besides stdin.
 */

import { readFileSync } from "node:fs";

import { EventEnvelope } from "../src/events.js";

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalStringify).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys.map((k) => JSON.stringify(k) + ":" + canonicalStringify(obj[k])).join(",") +
    "}"
  );
}

const raw = readFileSync(0, "utf-8").trim();
const parsed = EventEnvelope.parse(JSON.parse(raw));
process.stdout.write(canonicalStringify(parsed));
