/**
 * WS-16 R-21 Call-history detail page stories.
 *
 * SalmonScript covers the canonical staged→committed + staged→discarded
 * correlation (the demo-critical DOM contract). TunaContradiction flips
 * the decision path (staged→discarded, new staged→committed).
 * OnCallDemo exercises the cloud-LLM debug_oncall_issue tool path.
 *
 * Storybook story bodies must be synchronous (React 18). The page is
 * a server component that awaits `params`. Since the body of the page
 * is deterministic once `callId` is known, we extract the pure render
 * into `renderCallDetail()` and have the story call that directly.
 */
import type { Meta, StoryObj } from "@storybook/react";
import { renderCallDetail } from "../../app/dashboard/calls/[callId]/page";

function StoryPage({ callId }: { callId: string }) {
  return <>{renderCallDetail(callId)}</>;
}

const meta: Meta<typeof StoryPage> = {
  title: "Pages/CallDetailPage",
  component: StoryPage,
};
export default meta;
type Story = StoryObj<typeof StoryPage>;

export const SalmonScript: Story = {
  args: { callId: "call_salmon_demo" },
};

export const TunaContradiction: Story = {
  args: { callId: "call_tuna_contradiction" },
  parameters: {
    msw: {
      handlers: [
        {
          method: "GET",
          path: "/calls/:callId",
          fixture: "server/fixtures/call_detail_tuna_contradiction.json",
        },
      ],
    },
  },
};

export const OnCallDemo: Story = {
  args: { callId: "call_oncall_demo" },
  parameters: {
    msw: {
      handlers: [
        {
          method: "GET",
          path: "/calls/:callId",
          fixture: "server/fixtures/call_detail_oncall.json",
        },
      ],
    },
  },
};
