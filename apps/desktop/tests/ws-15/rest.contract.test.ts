/**
 * WS-15 §C-5 — REST consumer contract.
 *
 * Round-trips the WS-04 Zod schemas against the desktop fixture cast
 * (`MOCK_CONTACTS` in `src/lib/fixtures.ts`). msw-driven fetch glue
 * lands once WS-04 ships the real REST surface.
 */

import { describe, expect, it } from "vitest";
import {
  ContactOutListSchema,
  UserOutSchema,
} from "@cactus/api-types/rest";
import { MOCK_CONTACTS } from "../../src/lib/fixtures";

describe("REST consumer contract (C-5)", () => {
  it("MOCK_CONTACTS conforms to ContactOutListSchema", () => {
    expect(() => ContactOutListSchema.parse(MOCK_CONTACTS)).not.toThrow();
  });

  it("UserOut requires id + display_name", () => {
    expect(() =>
      UserOutSchema.parse({ id: "alice", display_name: "Alice" }),
    ).not.toThrow();
    expect(() =>
      UserOutSchema.parse({ id: "alice" }),
    ).toThrow();
  });

  it("ContactOutList rejects extra fields (strict)", () => {
    expect(() =>
      ContactOutListSchema.parse([
        {
          id: "c1",
          owner_id: "alice",
          peer_id: "bob",
          display_name: "Bob",
          extra: "not-allowed",
        },
      ]),
    ).toThrow();
  });
});
