/**
 * WS-16 R-21 Call-history list page stories.
 *
 * Async server components don't render in Storybook under React 18, so
 * the story calls the pure-sync `renderCallsList()` export from the
 * page module. The live Next.js route still uses the async default.
 */
import type { Meta, StoryObj } from "@storybook/react";
import { renderCallsList } from "../../app/dashboard/users/[userId]/calls/page";

function StoryPage({ userId }: { userId: string }) {
  return <>{renderCallsList(userId)}</>;
}

const meta: Meta<typeof StoryPage> = {
  title: "Pages/CallHistoryListPage",
  component: StoryPage,
  args: { userId: "alice" },
};
export default meta;
type Story = StoryObj<typeof StoryPage>;

export const Default: Story = {};

export const Empty: Story = {
  parameters: {
    msw: {
      handlers: [{ method: "GET", path: "/users/:userId/calls", body: [] }],
    },
  },
};
