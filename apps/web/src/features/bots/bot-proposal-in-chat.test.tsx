import { newBotCard } from "@sigo/bots/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { BotProposalInChat } from "./bot-proposal-in-chat.tsx";

vi.mock("../connectors/use-computer-facts.ts", () => ({
  useComputerFacts: () => ({ computerName: "MacBook Pro" }),
}));
vi.mock("./use-discovery-refresh.ts", () => ({ useDiscoveryRefreshOnMount: () => undefined }));

const readModels = vi.fn();
vi.mock("./model-access-api.ts", () => ({
  useModelAccessOverview: () =>
    useQuery({ queryKey: ["models"], queryFn: readModels, retry: false }),
}));

test("retrying a failed model lookup reads the models before allowing Create", async () => {
  readModels.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ codingPlans: [] });
  const onAnswer = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <BotProposalInChat
        card={newBotCard}
        environmentId="env"
        botName="Iris"
        device="Mac"
        pending={false}
        offline={false}
        onAnswer={onAnswer}
      />
    </QueryClientProvider>,
  );
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  expect(onAnswer).not.toHaveBeenCalled();
  const create = await screen.findByRole("button", { name: /^Create/ });
  fireEvent.click(create);
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ decision: "create" });
});
