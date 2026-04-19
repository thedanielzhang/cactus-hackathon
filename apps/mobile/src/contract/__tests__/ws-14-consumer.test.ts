/**
 * WS-14 consumer-side contract tests.
 *
 * Leaf workstream — WS-14 imports types from WS-00 (@cactus/api-types),
 * WS-03 (@cactus/rtc), WS-09 (@cactus/dispatcher). Each test below
 * exercises the published Zod schema or mock-contract entrypoint
 * against a fixture. Upstream schema drift fails here loudly.
 */
import { describe, expect, test } from "vitest";
import {
  ContactCreateSchema,
  ContactOutListSchema,
  ContactOutSchema,
  EventEnvelope,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  TopicChangedPayload,
  UserOutSchema,
  UtterancePayload,
} from "@cactus/api-types";
import { ToolsListResponseSchema } from "@cactus/api-types/tools";
import eventsFixture from "@cactus/api-types/fixtures/events.json";
import usersFixture from "@cactus/api-types/fixtures/users.json";
import contactsFixture from "@cactus/api-types/fixtures/contacts.json";
import toolsFixture from "@cactus/api-types/fixtures/tools_response_alice_default.json";
import stagingIdsFixture from "@cactus/api-types/fixtures/staging_ids.json";
import { createPeerMock } from "@cactus/rtc";
import {
  createMockDispatcher,
  emptyDispatcherState,
} from "@cactus/dispatcher/test-utils";
import type { DispatcherState } from "@cactus/dispatcher";

// ---------- Event payload shapes (WS-00) ----------

describe("WS-00 event payload consumer contracts", () => {
  const envs = eventsFixture as Array<{ kind: string; payload: unknown }>;

  test("each events.json entry parses as a full EventEnvelope", () => {
    for (const env of envs) {
      const r = EventEnvelope.safeParse(env);
      if (!r.success) {
        throw new Error(
          `EventEnvelope failed for kind=${env.kind}: ${r.error.message}`,
        );
      }
    }
  });

  test("UtterancePayload fixtures parse", () => {
    const u = envs.filter((e) => e.kind === "utterance");
    expect(u.length).toBeGreaterThan(0);
    for (const e of u) UtterancePayload.parse(e.payload);
  });

  test("TopicChangedPayload fixtures parse", () => {
    for (const e of envs.filter((e) => e.kind === "topic_changed")) {
      TopicChangedPayload.parse(e.payload);
    }
  });

  test("ToolStagedPayload fixtures parse", () => {
    for (const e of envs.filter((e) => e.kind === "tool_staged")) {
      ToolStagedPayload.parse(e.payload);
    }
  });

  test("ToolCommittedPayload fixtures parse", () => {
    for (const e of envs.filter((e) => e.kind === "tool_committed")) {
      ToolCommittedPayload.parse(e.payload);
    }
  });

  test("ToolDiscardedPayload fixtures parse", () => {
    for (const e of envs.filter((e) => e.kind === "tool_discarded")) {
      ToolDiscardedPayload.parse(e.payload);
    }
  });

  test("ToolResultPayload fixtures parse", () => {
    for (const e of envs.filter((e) => e.kind === "tool_result")) {
      ToolResultPayload.parse(e.payload);
    }
  });

  test("staging_id fixtures match expected 12-hex format", () => {
    const rows = stagingIdsFixture as Array<{ expected: string }>;
    for (const r of rows) {
      expect(r.expected).toMatch(/^[0-9a-f]{12}$/);
    }
  });
});

// ---------- REST shapes (WS-04 for Contacts/Users) ----------

describe("WS-04 REST consumer contracts", () => {
  test("UserOut fixtures parse", () => {
    for (const u of usersFixture as unknown[]) UserOutSchema.parse(u);
  });

  test("ContactOut fixtures parse (owner_id, peer_id, display_name present)", () => {
    const all = Object.values(contactsFixture as Record<string, unknown[]>).flat();
    for (const c of all) ContactOutSchema.parse(c);
  });

  test("ContactOutList parses array form", () => {
    const all = Object.values(contactsFixture as Record<string, unknown[]>).flat();
    ContactOutListSchema.parse(all);
  });

  test("ContactCreate accepts valid input", () => {
    ContactCreateSchema.parse({ peer_id: "bob", display_name: "Bob Salmon" });
  });

  test("ContactCreate rejects empty peer_id", () => {
    const r = ContactCreateSchema.safeParse({ peer_id: "", display_name: "x" });
    expect(r.success).toBe(false);
  });
});

// ---------- WS-13 tool catalog ----------

describe("WS-13 tool-catalog consumer contract", () => {
  test("ToolsListResponse fixture parses", () => {
    ToolsListResponseSchema.parse(toolsFixture);
  });

  test("every entry has name + kind + args_schema + enabled", () => {
    const parsed = ToolsListResponseSchema.parse(toolsFixture);
    for (const t of parsed.tools) {
      expect(typeof t.name).toBe("string");
      expect(["local", "cloud"].includes(t.kind)).toBe(true);
      expect(typeof t.enabled).toBe("boolean");
      expect(typeof t.args_schema).toBe("object");
    }
  });
});

// ---------- WS-09 dispatcher mock contract ----------

describe("WS-09 dispatcher consumer contract", () => {
  test("emptyDispatcherState has all 5 required fields", () => {
    const keys = Object.keys(emptyDispatcherState).sort();
    expect(keys).toEqual(["committed", "discarded", "staged", "topic", "utterances"]);
  });

  test("createMockDispatcher returns getSnapshot + subscribe + __setState + __apply", () => {
    const d = createMockDispatcher({});
    expect(typeof d.getSnapshot).toBe("function");
    expect(typeof d.subscribe).toBe("function");
    expect(typeof d.__setState).toBe("function");
    expect(typeof d.__apply).toBe("function");
  });

  test("__setState swaps in a new DispatcherState visible via getSnapshot", () => {
    const d = createMockDispatcher({});
    const next: Partial<DispatcherState> = {
      utterances: [
        {
          kind: "utterance",
          speaker: "self",
          text: "hi",
          confirmed: true,
          ts_started: "2026-04-19T17:00:00Z",
          ts_ended: "2026-04-19T17:00:01Z",
        },
      ],
    };
    d.__setState(next);
    const snap = d.getSnapshot();
    expect(snap.utterances.length).toBe(1);
    expect(snap.utterances[0]!.text).toBe("hi");
  });

  test("subscribe fires on __setState, unsubscribe prevents further fires", () => {
    const d = createMockDispatcher({});
    let fires = 0;
    const unsub = d.subscribe(() => {
      fires += 1;
    });
    d.__setState({ utterances: [] });
    expect(fires).toBe(1);
    unsub();
    d.__setState({ utterances: [] });
    expect(fires).toBe(1);
  });
});

// ---------- WS-03 createPeerMock ----------

describe("WS-03 createPeerMock consumer contract", () => {
  test("returns a PeerHandle with pc, localStream, remoteStream$.subscribe, hangup", () => {
    const h = createPeerMock({});
    expect(typeof h.pc.close).toBe("function");
    expect(h.localStream).toBeTruthy();
    expect(typeof h.remoteStream$.subscribe).toBe("function");
    expect(typeof h.hangup).toBe("function");
    h.hangup();
  });

  test("onLocalStream callback fires synchronously with a MediaStream-like object", () => {
    let seen: unknown = null;
    const h = createPeerMock({
      onLocalStream: (s) => {
        seen = s;
      },
    });
    expect(seen).toBeTruthy();
    h.hangup();
  });

  test("hangup() is idempotent (safe to call twice)", () => {
    const h = createPeerMock({});
    h.hangup();
    // Second call must not throw.
    expect(() => h.hangup()).not.toThrow();
  });
});
