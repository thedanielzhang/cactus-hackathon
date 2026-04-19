/**
 * WS-16 R-19 Tool Config page stories.
 *
 * Uses the page's sync `ToolConfigPageBody` export (not the async
 * default) because Storybook-bundled React 18 can't consume a
 * Promise-backed `use(params)` call.
 */
import type { Meta, StoryObj } from "@storybook/react";
import { ToolConfigPageBody } from "../../app/dashboard/users/[userId]/tools/page";
import { ALICE_TOOLS } from "../lib/fixtures/tools";

const meta: Meta<typeof ToolConfigPageBody> = {
  title: "Pages/ToolConfigPage",
  component: ToolConfigPageBody,
  args: { userId: "alice" },
};
export default meta;
type Story = StoryObj<typeof ToolConfigPageBody>;

export const Default: Story = {};

export const AllDisabled: Story = {
  parameters: {
    msw: {
      handlers: [
        {
          method: "GET",
          path: "/users/:userId/tools",
          body: ALICE_TOOLS.map((t) => ({ ...t, enabled: false })),
        },
      ],
    },
  },
};

export const WithOverrides: Story = {
  parameters: {
    msw: {
      handlers: [
        {
          method: "GET",
          path: "/users/:userId/tools",
          body: ALICE_TOOLS.map((t) => ({
            ...t,
            trigger_override: `override for ${t.name}`,
          })),
        },
      ],
    },
  },
};
