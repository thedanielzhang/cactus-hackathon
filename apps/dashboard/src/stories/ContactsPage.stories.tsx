/**
 * WS-16 R-20 Contacts page stories.
 *
 * Uses the page's sync `ContactsPageBody` export (not the async
 * default) because Storybook-bundled React 18 can't consume a
 * Promise-backed `use(params)` call.
 */
import type { Meta, StoryObj } from "@storybook/react";
import { ContactsPageBody } from "../../app/dashboard/users/[userId]/contacts/page";
import { ALICE_CONTACTS } from "../lib/fixtures/contacts";

const meta: Meta<typeof ContactsPageBody> = {
  title: "Pages/ContactsPage",
  component: ContactsPageBody,
  args: { userId: "alice" },
};
export default meta;
type Story = StoryObj<typeof ContactsPageBody>;

export const Default: Story = {};

export const Empty: Story = {
  parameters: {
    msw: {
      handlers: [
        { method: "GET", path: "/users/:userId/contacts", body: [] },
      ],
    },
  },
};

export const ManyRows: Story = {
  parameters: {
    msw: {
      handlers: [
        {
          method: "GET",
          path: "/users/:userId/contacts",
          body: Array.from({ length: 50 }, (_, i) => ({
            ...ALICE_CONTACTS[0],
            id: `contact_${i}`,
            peer_id: `peer_${i}`,
            display_name: `Contact ${i}`,
          })),
        },
      ],
    },
  },
};
