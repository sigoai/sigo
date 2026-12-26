import type { BotDecisionCardView, ErrorDecisionPayload } from "@sigo/bots/contract";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const host = (name: string) => (props: Record<string, unknown>) => createElement(name, props);
  return {
    Platform: { OS: "ios", Version: 18 },
    View: host("View"),
    Text: host("Text"),
    Pressable: host("Pressable"),
    TextInput: host("TextInput"),
    ActivityIndicator: host("ActivityIndicator"),
    StyleSheet: {
      hairlineWidth: 0.5,
      create: <T,>(styles: T) => styles,
    },
  };
});
vi.mock("../../primitives/icon/Icon.tsx", async () => {
  const { createElement } = await import("react");
  return {
    Icon: (props: Record<string, unknown>) => createElement("Icon", props),
  };
});
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCard: "#1C1C1E",
    surfaceCardDim: "#1A1A20",
    lineHair: "#333",
    statusAttention: "#FF453A",
    statusAttentionRing: "#FF453A60",
    statusDone: "#30D158",
    danger: "#FF453A",
    fg: "#FFF",
    fgMuted: "#AAA",
    fgSubtle: "#777",
    fillKey: "#2C2C2E",
    fgOnPrimary: "#000",
    fgDisabled: "#555",
    lineControl: "#666",
  }),
}));
vi.mock("../../../platform/theme/themeState.ts", () => ({
  useMobilePlatform: () => "ios",
}));

const { BotDecisionCard } = await import("./BotDecisionCard.tsx");

function guardrailCard(overrides: Partial<BotDecisionCardView> = {}): BotDecisionCardView {
  return {
    id: "card-guardrail",
    botId: "bot-iris",
    taskId: "task-43",
    taskNumber: 43,
    kind: "guardrail",
    status: "pending",
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    payload: {
      title: "Add index to orders table",
      ruleId: "prod_db",
      ruleLabel: "Production writes need your approval",
      actionCommand: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
      detail: "On cloud-1 · lock under 2 s expected",
    },
    ...overrides,
  } as BotDecisionCardView;
}

function byTestId(root: ReturnType<typeof createRoot>, id: string) {
  const found = root.container.queryAll((node) => node.props.testID === id)[0];
  if (!found) throw new Error(`Element with testID=${id} not found`);
  return found;
}

describe("BotDecisionCard (mobile)", () => {
  it("says in plain words that text from outside caused it, and leads to Bot settings", () => {
    const onOpenBotSettings = vi.fn();
    const root = createRoot({ textComponentTypes: ["Text"] });
    const card = guardrailCard({
      payload: {
        title: "Approve MEMORY.md update",
        ruleId: "tainted_write",
        ruleLabel: "Untrusted content taint guard",
        actionCommand: "Prefers tabs",
      },
    });
    act(() =>
      root.render(
        <BotDecisionCard card={card} botName="Iris" onOpenBotSettings={onOpenBotSettings} />,
      ),
    );
    const text = root.container
      .queryAll((node) => node.type === "Text")
      .map((node) => String(node.props.children))
      .join(" ");
    expect(text).toContain("Iris received text from outside");
    expect(text).not.toMatch(/taint|untrusted/i);
    const link = root.container.queryAll(
      (node) => node.props.accessibilityLabel === "Open Bot settings",
    )[0];
    act(() => link?.props.onPress());
    expect(onOpenBotSettings).toHaveBeenCalledOnce();
  });

  it("renders open guardrail with Approve / Decline / Open terminal and submits explicit approval", () => {
    const onAnswer = vi.fn();
    const onOpenTerminal = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionCard
          card={guardrailCard()}
          timeLabel="waiting 1 min"
          onAnswer={onAnswer}
          onOpenTerminal={onOpenTerminal}
        />,
      ),
    );

    const approve = byTestId(root, "bot-decision-card-card-guardrail-approve");
    act(() => approve.props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve", fullTextOpened: true });

    const terminal = byTestId(root, "bot-decision-card-card-guardrail-open-terminal");
    act(() => terminal.props.onPress());
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
  });

  it("lets a long action be approved only after its full text was shown", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    const base = guardrailCard();
    const card = {
      ...base,
      payload: {
        ...base.payload,
        actionCommand: "Cut here.",
        fullTextRequired: true,
        fields: [{ label: "Command", value: `echo ${"a".repeat(800)}; rm -rf ~/work` }],
      },
    } as BotDecisionCardView;
    act(() => root.render(<BotDecisionCard card={card} onAnswer={onAnswer} />));

    const id = "bot-decision-card-card-guardrail";
    expect(byTestId(root, `${id}-approve`).props.disabled).toBe(true);
    expect(byTestId(root, `${id}-approve-reason`)).toBeTruthy();

    act(() => byTestId(root, `${id}-show-full-text`).props.onPress());
    act(() => byTestId(root, `${id}-approve`).props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve", fullTextOpened: true });
    act(() => root.unmount());
  });

  it("asks several questions in turn and sends every pick at once (decision 0141)", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    const card = {
      id: "card-q",
      botId: "bot-iris",
      kind: "question",
      status: "pending",
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
      payload: {
        title: "Place the materials",
        prompt: "Where?",
        options: [],
        questions: [
          {
            question: "Where?",
            options: [
              { key: "1", label: "Materials", keys: ["1"] },
              { key: "2", label: "Other reply…", keys: ["2"], typed: true },
            ],
          },
          {
            question: "Which parts?",
            multiple: true,
            options: [
              { key: "1", label: "Rules", keys: ["1"] },
              { key: "2", label: "Memory", keys: ["2"] },
            ],
          },
        ],
      },
    } as BotDecisionCardView;
    act(() => root.render(<BotDecisionCard card={card} onAnswer={onAnswer} />));
    const id = "bot-decision-card-card-q";
    act(() => byTestId(root, `${id}-option-1`).props.onPress());
    expect(byTestId(root, `${id}-next`).props.disabled).toBe(true);
    act(() => byTestId(root, `${id}-option-2`).props.onPress());
    expect(byTestId(root, `${id}-option-2`).props.accessibilityState).toEqual({
      disabled: false,
      checked: true,
    });
    act(() => byTestId(root, `${id}-next`).props.onPress());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ kind: "picks", picks: [["1"], ["2"]] });
    act(() => root.unmount());
  });

  it("collapses resolved cards into a single summary line and disables expired cards", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionCard
          card={guardrailCard({
            status: "answered",
            answeredBy: "MacBook Pro",
            answer: { decision: "approve" },
          })}
          currentDeviceLabel="iPhone"
          onAnswer={onAnswer}
        />,
      ),
    );
    const texts = root.container
      .queryAll((node) => node.type === "Text")
      .map((n) => n.props.children);
    expect(texts.join(" ")).toContain("Approved on MacBook Pro");
    expect(
      root.container.queryAll((n) => n.props.testID === "bot-decision-card-card-guardrail-approve"),
    ).toHaveLength(0);

    act(() =>
      root.render(
        <BotDecisionCard
          card={guardrailCard({
            status: "expired",
            staleReason: "Expired · task canceled",
          })}
          onAnswer={onAnswer}
        />,
      ),
    );
    const expiredApprove = byTestId(root, "bot-decision-card-card-guardrail-approve");
    expect(expiredApprove.props.disabled).toBe(true);
    act(() => root.unmount());
  });

  it("renders delivery evidence with Live Preview and read-only diff file actions", () => {
    const onOpenPreview = vi.fn();
    const onOpenFileDiff = vi.fn();
    const onAnswer = vi.fn();
    const delivery: BotDecisionCardView = {
      id: "card-delivery",
      botId: "bot-iris",
      taskId: "task-41",
      taskNumber: 41,
      kind: "delivery",
      status: "pending",
      version: 2,
      createdAt: 1000,
      updatedAt: 2000,
      payload: {
        title: "Safari payment button unresponsive",
        proofId: "proof-41",
        summary: ["Fixed touch target handler for Safari"],
        criteria: [{ id: "c1", text: "Pay button works on Safari", status: "verified" }],
        checks: ["CI passed"],
        previewState: "ready",
        previewTitle: "Live preview · pay page",
        files: [{ path: "src/pay/pay-button.tsx", add: 38, del: 12 }],
        additions: 38,
        deletions: 12,
        totalFiles: 1,
      },
    };
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionCard
          card={delivery}
          onAnswer={onAnswer}
          onOpenPreview={onOpenPreview}
          onOpenFileDiff={onOpenFileDiff}
        />,
      ),
    );

    act(() => byTestId(root, "bot-decision-card-card-delivery-open-preview").props.onPress());
    expect(onOpenPreview).toHaveBeenCalledTimes(1);

    act(() => byTestId(root, "bot-decision-card-card-delivery-file-0").props.onPress());
    expect(onOpenFileDiff).toHaveBeenCalledWith("src/pay/pay-button.tsx");

    act(() => byTestId(root, "bot-decision-card-card-delivery-approve-merge").props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "approve_merge" });
    act(() => root.unmount());
  });
});

describe("BotDecisionCard typed answers", () => {
  it("gives the text back when it was not delivered and clears it when it was", async () => {
    const onAnswer = vi.fn(async () => false);
    const root = createRoot();
    act(() => root.render(<BotDecisionCard card={guardrailCard()} onAnswer={onAnswer} />));
    const id = `bot-decision-card-${guardrailCard().id}`;
    act(() => byTestId(root, `${id}-decline`).props.onPress());
    act(() => byTestId(root, `${id}-compose-input`).props.onChangeText("Not on a Friday"));
    await act(async () => byTestId(root, `${id}-compose-submit`).props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "reject", note: "Not on a Friday" });
    expect(byTestId(root, `${id}-compose-input`).props.value).toBe("Not on a Friday");

    onAnswer.mockResolvedValueOnce(true);
    await act(async () => byTestId(root, `${id}-compose-submit`).props.onPress());
    expect(
      root.container.queryAll((node) => node.props.testID === `${id}-compose-input`),
    ).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("BotDecisionCard turn Error cards (mobile, decision 0122)", () => {
  function turnErrorCard(
    payload: Omit<ErrorDecisionPayload, "tried" | "turnId">,
  ): BotDecisionCardView {
    return {
      id: "card-turn",
      botId: "bot-iris",
      kind: "error",
      status: "pending",
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
      payload: { tried: [], turnId: "turn_1", retryItemId: "item_1", ...payload },
    };
  }

  function allText(root: ReturnType<typeof createRoot>): string {
    return root.container
      .queryAll((node) => node.type === "Text")
      .map((n) => String(n.props.children))
      .join(" ");
  }

  it("shows the model failure cause and last output, with Retry and Open model settings", () => {
    const onAnswer = vi.fn();
    const onOpenModelSettings = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionCard
          botName="Iris"
          onAnswer={onAnswer}
          onOpenModelSettings={onOpenModelSettings}
          card={turnErrorCard({
            title: "Codex stopped before answering",
            summary: "Codex exited with code 1 before its first reply.",
            cause: "model",
            agentLabel: "codex",
            outputTail: ["error: Codex exited (code 1)"],
          })}
        />,
      ),
    );
    const text = allText(root);
    expect(text).toContain("Failed");
    expect(text).toContain("Last output from codex");
    expect(text).toContain("error: Codex exited (code 1)");

    act(() => byTestId(root, "bot-decision-card-card-turn-open-model-settings").props.onPress());
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
    act(() => byTestId(root, "bot-decision-card-card-turn-retry").props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
    act(() => root.unmount());
  });

  it("quotes an interrupted message and offers Dismiss", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    act(() =>
      root.render(
        <BotDecisionCard
          botName="Iris"
          onAnswer={onAnswer}
          card={turnErrorCard({
            title: "Your message was interrupted",
            summary: "Sigo restarted on MacBook Pro while Iris was answering.",
            cause: "interrupted",
            quote: "Check the JPY rounding",
          })}
        />,
      ),
    );
    const text = allText(root);
    expect(text).toContain("Check the JPY rounding");
    expect(text).toContain("Iris does not rerun it on its own");
    act(() => byTestId(root, "bot-decision-card-card-turn-dismiss").props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
    act(() => root.unmount());
  });

  it("can run a turn again that no message started", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    const card = turnErrorCard({
      title: "Codex stopped before answering",
      summary: "Codex exited with code 3.",
      cause: "model",
      retryItemId: undefined,
      retryTurnId: "turn_1",
    });
    act(() => root.render(<BotDecisionCard botName="Iris" onAnswer={onAnswer} card={card} />));
    expect(allText(root)).not.toContain("your last message");
    act(() => byTestId(root, "bot-decision-card-card-turn-retry").props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "retry" });
    act(() => root.unmount());
  });

  it("gives a Routine turn failure no Retry: Open model settings and Dismiss only", () => {
    const onAnswer = vi.fn();
    const root = createRoot();
    const card: BotDecisionCardView = {
      id: "card-turn",
      botId: "bot-iris",
      kind: "error",
      status: "pending",
      version: 1,
      createdAt: 1000,
      updatedAt: 1000,
      payload: {
        title: "Codex stopped before answering",
        summary: "Codex exited with code 3.",
        tried: [],
        cause: "model",
        turnId: "turn_r",
      },
    };
    act(() =>
      root.render(
        <BotDecisionCard
          botName="Iris"
          onAnswer={onAnswer}
          onOpenModelSettings={() => undefined}
          card={card}
        />,
      ),
    );
    expect(
      root.container.queryAll((n) => n.props.testID === "bot-decision-card-card-turn-retry"),
    ).toHaveLength(0);
    expect(allText(root)).not.toContain("Retry sends your last message again");
    byTestId(root, "bot-decision-card-card-turn-open-model-settings");
    act(() => byTestId(root, "bot-decision-card-card-turn-dismiss").props.onPress());
    expect(onAnswer).toHaveBeenCalledWith({ decision: "dismiss" });
    act(() => root.unmount());
  });
});
