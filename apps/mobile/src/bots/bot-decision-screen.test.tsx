import type { BotDecisionCardView } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ ScrollView: "ScrollView", Text: "Text", View: "View" }));
vi.mock("../page-header/page-stack.tsx", () => ({ PageStack: "PageStack" }));
vi.mock("../page-header/screen-modal.tsx", () => ({ ScreenModal: "ScreenModal" }));
vi.mock("../page-header/use-page-scrolled.ts", () => ({
  usePageScrolled: () => ({ scrolled: false, scrollProps: {} }),
}));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone" }),
}));
vi.mock("../ui/index.ts", () => ({ BotDecisionCard: "BotDecisionCard", Callout: "Callout" }));
vi.mock("./live-preview-sheet.tsx", () => ({
  LivePreviewModal: "LivePreviewModal",
  ProofDiffModal: "ProofDiffModal",
  ProofMediaModal: "ProofMediaModal",
}));

import { BotDecisionScreen } from "./bot-decision-screen.tsx";

const card = {
  id: "card-d",
  kind: "delivery",
  status: "pending",
  version: 1,
  payload: { title: "Fix Safari", proofId: "proof-1" },
} as unknown as BotDecisionCardView;

function render(overrides: Partial<Parameters<typeof BotDecisionScreen>[0]> = {}) {
  const onClose = vi.fn();
  const root = createRoot({ textComponentTypes: ["Text", "Callout"] });
  act(() =>
    root.render(
      <BotDecisionScreen
        service={new URL("https://relay.example")}
        botName="Iris"
        card={card}
        onClose={onClose}
        onAnswer={vi.fn(async () => ({ ok: true }))}
        {...overrides}
      />,
    ),
  );
  const cardNode = () => {
    const node = root.container.queryAll(({ type }) => type === "BotDecisionCard")[0];
    if (!node) throw new Error("Missing card");
    return node;
  };
  const notice = () =>
    root.container.queryAll(({ props }) => props.testID === "bot-decision-screen-notice")[0]?.props;
  return { root, onClose, cardNode, notice };
}

describe("BotDecisionScreen (IOSBotChat page=card)", () => {
  it("disables the card while an answer is on its way and says when it was not delivered", async () => {
    let reject: (error: Error) => void = () => undefined;
    const onAnswer = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((_, fail) => {
          reject = fail;
        }),
    );
    const { root, onClose, cardNode, notice } = render({ onAnswer });
    let delivered: Promise<boolean> | undefined;
    act(() => {
      delivered = cardNode().props.onAnswer({ decision: "approve" });
    });
    expect(cardNode().props.pending).toBe(true);
    await act(async () => {
      reject(new Error("Offline"));
      await delivered;
    });
    expect(await delivered).toBe(false);
    expect(cardNode().props.pending).toBe(false);
    expect(notice()?.children).toBe(
      "Could not submit decision. Check your connection and try again.",
    );
    expect(onClose).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("confirms a reply that was sent and reports one that was not", async () => {
    const onReply = vi.fn(async () => undefined);
    const { root, cardNode, notice } = render({ onReply });
    await act(async () => {
      expect(await cardNode().props.onReply("Use main")).toBe(true);
    });
    expect(notice()).toMatchObject({ tone: "accent", children: "Reply sent to Iris." });

    onReply.mockRejectedValueOnce(new Error("Offline"));
    await act(async () => {
      expect(await cardNode().props.onReply("Use main")).toBe(false);
    });
    expect(notice()).toMatchObject({
      tone: "warning",
      children:
        "Could not confirm that your reply was sent. Check the chat before sending it again.",
    });
    act(() => root.unmount());
  });

  it("says when the live preview could not be reached", async () => {
    const onOpenPreview = vi.fn(async () => Promise.reject(new Error("Offline")));
    const { root, cardNode, notice } = render({ onOpenPreview });
    await act(async () => cardNode().props.onWakePreview());
    expect(notice()?.children).toBe(
      "Could not open the live preview. Check your connection and try again.",
    );
    act(() => root.unmount());
  });
});
