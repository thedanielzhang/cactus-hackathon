/**
 * WS-06 mock contract — canned `ToolStagedPayload` arrays keyed by
 * salmon-script turn number.
 *
 * Exported so WS-08 (commit-review) and WS-09 (dispatcher) can develop
 * and test their logic without running Cactus / FunctionGemma. The
 * fixture is the inverse of `fixtures/events/salmon.jsonl`: that file
 * drives the STT/event-stream side; this file drives the agent-tick
 * output side.
 *
 * Turn numbering matches the 1-based `seq` in `salmon.jsonl` and the
 * 8-turn Alice/Bob conversation in PRD §2 Demo A:
 *
 *   turn 1  Alice: "Hey Bob, I need salmon for tomorrow."
 *   turn 2  Bob:   "How much do you need?"
 *   turn 3  Alice: "I need 15 pounds of salmon."
 *   turn 4  Bob:   "Let me check inventory. We've got 25 pounds in stock."
 *   turn 5  Alice: "Great, what's the price?"
 *   turn 6  Bob:   "Seven dollars a pound works for that volume."
 *   turn 7  Alice: "OK, seven per pound works. Let's do 15 pounds."
 *   turn 8  Alice: "Thanks Bob, I'll see you tomorrow."
 *
 * 5 representative entries are pinned (turns 1, 3, 4, 7, 8). Turns
 * without a staged call (2, 5, 6) intentionally have no key — absence
 * means "no new staging this turn" rather than "empty array." Consumer
 * tests iterate via `Object.entries(SALMON_STAGED_CALLS)` so they can
 * distinguish.
 *
 * Every entry is a valid `ToolStagedPayload` (per WS-00 Zod schema),
 * asserted by the sibling round-trip test (see test-plan-design-ws-06.md
 * §C-4). `staging_id` values are pre-computed via the WS-00 helper
 * `makeStagingId(call_id="call_salmon_demo", topic_id=<see map>, tool,
 * args)` so the ids correlate with event-log events at the correct
 * `(call_id, topic_id, tool, args)` tuple.
 */

import type { ToolStagedPayload } from "@cactus/api-types";

/**
 * Topic ids used when pre-computing `staging_id` values below. Keeping
 * them here (rather than inline in the `makeStagingId` call) makes it
 * obvious which staged calls belong to which demo topic — useful for
 * WS-08's commit-review tests that walk the staged buffer per topic.
 *
 * Topic labels are the same ones MAD's topic projection will emit on
 * the same transcript per plan.md §2.6; if the projection tunes to
 * different labels, the ids here update in lockstep (they are just
 * stable opaque strings for fixture purposes).
 */
export const SALMON_TOPIC_IDS = {
  introducingNeed: "topic_salmon_intro",
  negotiatingQty: "topic_salmon_qty",
  pricing: "topic_salmon_price",
  closing: "topic_salmon_close",
} as const;

/**
 * Keyed by 1-based turn number. Only turns that produce a new staged
 * call are listed. See header for full script alignment.
 */
export const SALMON_STAGED_CALLS: Record<number, ToolStagedPayload[]> = {
  // Turn 1 — Alice names the item; Bob's agent should stage an
  // inventory check. (Both sides' agents run; the on-device tool
  // `check_local_inventory` is Bob's, so in the demo it's Bob's client
  // that actually executes this one. For the fixture we pin the
  // staged-call payload shape independently of which client emitted
  // it — WS-08 and WS-09 consume the payload, not its origin client.)
  1: [
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_intro",
      //                 "check_local_inventory", {item: "salmon"})
      staging_id: "dce974897e33",
      tool: "check_local_inventory",
      args: { item: "salmon" },
      rationale:
        "Buyer asked for salmon for tomorrow — check inventory before quoting.",
      tool_kind: "local",
    },
  ],

  // Turn 3 — quantity now known; stage the purchase-log tool with
  // unit_price still null. Dispatcher dedup (WS-09) keeps the earlier
  // check_local_inventory staged as well; WS-08 commit-review will
  // decide whether both fire at topic close.
  3: [
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_qty",
      //                 "log_purchase_to_sheet",
      //                 {item: "salmon", qty: 15, unit_price: null})
      staging_id: "6bbf807b48a9",
      tool: "log_purchase_to_sheet",
      args: { item: "salmon", qty: 15, unit_price: null },
      rationale:
        "Quantity (15 lb) established; pre-stage the purchase row with price to be filled in later.",
      tool_kind: "cloud",
    },
  ],

  // Turn 4 — Bob confirmed 25 lb in stock via a real on-device tool
  // call in the demo. For the fixture we model the *agent tick's*
  // staged-call output, not the tool result. No new stage this turn
  // from the buyer side; include a sample where Bob's agent also
  // stages a todo-for-Bob to confirm the pack-out.
  4: [
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_qty",
      //                 "update_local_todo",
      //                 {item: "pack 15lb salmon for Alice", status: "pending"})
      staging_id: "45f022778159",
      tool: "update_local_todo",
      args: { item: "pack 15lb salmon for Alice", status: "pending" },
      rationale:
        "Seller confirmed stock; pre-stage a pack-out task on seller's local todo list.",
      tool_kind: "local",
    },
  ],

  // Turn 7 — price and quantity both resolved; re-stage the purchase
  // row with unit_price filled. Different `args` -> different
  // `staging_id` from turn 3 (dispatcher treats them as distinct).
  // WS-08's job at topic-close is to discard the turn-3 stale version
  // and commit this one.
  7: [
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_price",
      //                 "log_purchase_to_sheet",
      //                 {item: "salmon", qty: 15, unit_price: 7})
      staging_id: "dece0ce15736",
      tool: "log_purchase_to_sheet",
      args: { item: "salmon", qty: 15, unit_price: 7 },
      rationale:
        "Buyer agreed $7/lb × 15 lb. Re-stage the purchase row with full args.",
      tool_kind: "cloud",
    },
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_price",
      //                 "update_local_todo",
      //                 {item: "buy salmon", status: "pending"})
      staging_id: "8f615ecf5bd8",
      tool: "update_local_todo",
      args: { item: "buy salmon", status: "pending" },
      rationale:
        "Buyer agreed the deal; pre-stage the buyer-side todo to mark 'done' at call close.",
      tool_kind: "local",
    },
  ],

  // Turn 8 — Alice signs off; heuristic flips the pending todo to done.
  8: [
    {
      kind: "tool_staged",
      // = makeStagingId("call_salmon_demo", "topic_salmon_close",
      //                 "update_local_todo",
      //                 {item: "buy salmon", status: "done"})
      staging_id: "e7ec8aae3638",
      tool: "update_local_todo",
      args: { item: "buy salmon", status: "done" },
      rationale:
        "Topic closed affirmatively with thanks; mark the buy-salmon todo done.",
      tool_kind: "local",
    },
  ],
};

/**
 * Compile-time check: every staged payload matches `ToolStagedPayload`.
 * WS-08 / WS-09 importers rely on this type to flow through their test
 * code unchanged. If WS-00 renames a field (e.g., `tool_kind` back to
 * `kind`), this file fails `tsc` before downstream tests run.
 */
export type SalmonStagedCallsFixture = typeof SALMON_STAGED_CALLS;
