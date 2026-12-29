import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type JSX,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import {
  type OperationApprovalSliceVm,
  type SidebarInboxSliceVm,
  SigoDevices,
  type SigoDevicesModule,
  SigoInbox,
  type WaitingSliceVm,
} from "sigo-native";

import { deviceName } from "../settings/owner-devices-format.ts";
import { CapsuleButton, Dialog } from "../ui/index.ts";
import { ApprovalFacts, Fact } from "./ApprovalFacts.tsx";
import {
  ASK_FOR_ANOTHER_REQUEST,
  DECISION_NOT_CONFIRMED,
  isDecided,
  mapOperationApprovalSlice,
  type OperationApprovalDecision,
  operationApprovalStatus,
} from "./operation-approval.ts";
import {
  answersNow,
  deviceOf,
  deviceOutcome,
  type DeviceSaid,
  deviceSaid,
  openedRequest,
  operationOf,
  type RequestRef,
  type WaitingDevice,
} from "./request-card.ts";

export interface RequestCardCalls {
  readonly devices: Pick<SigoDevicesModule, "approve" | "deny" | "approveOn" | "denyOn">;
  readonly decideOperation: (typeof SigoInbox)["decideOperationApproval"];
}

export interface RequestCardHostProps {
  readonly waiting: Accessor<WaitingSliceVm | undefined>;
  readonly inbox: Accessor<SidebarInboxSliceVm | undefined>;
  readonly isThisComputer: (environmentId: string) => boolean;
  readonly signedIn: Accessor<boolean>;
  /** Goes where a person signs in to see their devices. */
  readonly onSignIn: () => void;
  /** Replaces native calls in fixtures. */
  readonly calls?: RequestCardCalls;
}

const NATIVE: RequestCardCalls = {
  devices: SigoDevices,
  decideOperation: (...args) => SigoInbox.decideOperationApproval(...args),
};

type Opened =
  | { readonly ref: RequestRef; readonly device: WaitingDevice }
  | { readonly ref: RequestRef; readonly operation: OperationApprovalSliceVm };

/**
 * A new device or an operation, in a card over the page: from its row under `Needs you` in
 * Terminals and from `Next` (rule A18). Mounted once.
 */
export function RequestCardHost(props: RequestCardHostProps) {
  // What was asked when the card opened stays, also when the Computer no longer lists it.
  const opened = computed<Opened | null>((before) => {
    const ref = openedRequest();
    if (!ref) return null;
    if (before?.ref === ref) return before;
    if (ref.kind === "device") {
      const device = deviceOf(props.waiting(), ref);
      return device ? { ref, device } : null;
    }
    const operation = operationOf(props.inbox(), ref);
    return operation ? { ref, operation } : null;
  });
  return (
    <>
      {() => {
        const card = opened();
        if (!card) return null;
        return "device" in card ? (
          <DeviceCard {...props} request={card.ref} asked={card.device} />
        ) : (
          <OperationCard {...props} request={card.ref} asked={card.operation} />
        );
      }}
    </>
  );
}

interface CardProps {
  readonly request: RequestRef;
  /** What it asks, word for word. */
  readonly title: string;
  readonly facts: JSX.Element;
  /** Why it cannot be answered now, or how it ended. */
  readonly status: () => string;
  readonly problem: () => string;
  readonly children: JSX.Element;
}

function Card(props: CardProps) {
  // The keyboard starts at the card and not at one of the answers (rule A16).
  const card = signal<ViewRef | null>(null);
  effect(() => card()?.focus());
  return (
    <Dialog
      open
      overMain
      size="form"
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={props.title}
      testID="request-card"
      onOpenChange={({ open }) => {
        if (!open) close(props.request);
      }}
    >
      <View
        ref={(view) => card.set(view)}
        testID="request-card-body"
        focusable
        role="group"
        accessibilityLabel={props.title}
        class="flex-col outline-none"
      >
        <Text
          role="header"
          testID="request-card-title"
          class="mb-3 text-[17px] leading-[24px] font-semibold text-fg"
        >
          {props.title}
        </Text>
        {props.facts}
        {() =>
          props.status() ? (
            <Text
              role="status"
              testID="request-card-status"
              class="mt-3 text-(--text-body) leading-[20px] text-fg-muted"
            >
              {props.status()}
            </Text>
          ) : null
        }
        {() =>
          props.problem() ? (
            <Text
              role="alert"
              testID="request-card-problem"
              class="mt-3 text-(--text-label) leading-[16px] text-danger"
            >
              {props.problem()}
            </Text>
          ) : null
        }
        <View class="mt-6 flex-row items-center justify-end gap-2">{props.children}</View>
      </View>
    </Dialog>
  );
}

function close(request: RequestRef): void {
  if (openedRequest() === request) openedRequest.set(null);
}

function Answers(props: {
  readonly no: string;
  readonly disabled: () => boolean;
  readonly onAnswer: (approve: boolean) => void;
}) {
  return (
    <>
      <CapsuleButton
        testID="request-card-decline"
        size="lg"
        tone="filled"
        label={props.no}
        disabled={props.disabled()}
        onPress={() => props.onAnswer(false)}
      />
      <CapsuleButton
        testID="request-card-approve"
        size="lg"
        tone="primary"
        label="Approve"
        disabled={props.disabled()}
        onPress={() => props.onAnswer(true)}
      />
    </>
  );
}

function CloseButton(props: { readonly request: RequestRef }) {
  return (
    <CapsuleButton
      testID="request-card-close"
      size="lg"
      tone="filled"
      label="Close"
      onPress={() => close(props.request)}
    />
  );
}

function timeLeft(untilMs: number): number {
  return Math.max(0, untilMs - Date.now());
}

function notConnected(computer: string): string {
  return `${computer} is not connected. You can answer when it is connected again.`;
}

function DeviceCard(
  props: RequestCardHostProps & { readonly request: RequestRef; readonly asked: WaitingDevice },
) {
  const { request, asked } = props;
  const { devices } = props.calls ?? NATIVE;
  const { environmentId, deviceId, code, expiresAtMs } = asked;
  const here = props.isThisComputer(environmentId);
  const computer = here ? "This computer" : asked.computerName;
  const busy = signal(false);
  const problem = signal("");
  const decided = signal<boolean | null>(null);
  const expired = signal(false);
  const timer = setTimeout(() => expired.set(true), timeLeft(expiresAtMs));
  cleanup(() => clearTimeout(timer));

  const said = computed<DeviceSaid>((before) => deviceSaid(props.waiting(), request, code, before));
  const over = computed(() => decided() !== null || said().over || expired());
  const canAnswer = computed(() => !over() && !said().held && props.signedIn());

  // Its Host lets the device in only while it shows the code that was compared here.
  const answer = async (approve: boolean) => {
    if (!canAnswer() || busy()) return;
    busy.set(true);
    problem.set("");
    try {
      const done = await (approve
        ? here
          ? devices.approve(deviceId, code, expiresAtMs)
          : devices.approveOn(environmentId, deviceId, code, expiresAtMs)
        : here
          ? devices.deny(deviceId)
          : devices.denyOn(environmentId, deviceId));
      if (done) decided.set(approve);
      else problem.set("That didn't go through. The device or its request has changed.");
    } catch {
      problem.set("Could not confirm the decision. Check the device before trying again.");
    } finally {
      busy.set(false);
    }
  };
  const status = () => {
    if (over()) return deviceOutcome(decided() ?? said().approved, expired());
    if (said().held) return notConnected(computer);
    return props.signedIn() ? "" : "Sign in to answer. Your devices belong to your account.";
  };
  return (
    <Card
      request={request}
      title={`${deviceName({ name: asked.name || null })} wants to connect`}
      facts={
        <View class="gap-1">
          <Fact label="To" value={computer} />
          <Fact label="Code" value={code} mono />
          <Text class="mt-1 text-(--text-label) text-fg-muted">
            Approve only when its screen shows the same code.
          </Text>
        </View>
      }
      status={status}
      problem={problem}
    >
      {() => {
        if (over()) return <CloseButton request={request} />;
        return props.signedIn() ? (
          <Answers
            no="Deny"
            disabled={() => busy() || !canAnswer()}
            onAnswer={(approve) => void answer(approve)}
          />
        ) : (
          <CapsuleButton
            testID="request-card-sign-in"
            size="lg"
            tone="primary"
            label="Sign in"
            onPress={() => {
              close(request);
              props.onSignIn();
            }}
          />
        );
      }}
    </Card>
  );
}

function OperationCard(
  props: RequestCardHostProps & {
    readonly request: RequestRef;
    readonly asked: OperationApprovalSliceVm;
  },
) {
  const { request, asked } = props;
  const { decideOperation } = props.calls ?? NATIVE;
  const busy = signal(false);
  const problem = signal("");
  /** The state that the Host reported for the decision made here. */
  const decided = signal<OperationApprovalSliceVm["state"]>("pending");
  const last = computed<OperationApprovalSliceVm>(
    (before) => operationOf(props.inbox(), request) ?? before ?? asked,
  );
  const answers = computed(() => answersNow(props.waiting(), request));
  const gone = computed<boolean>((before) =>
    answers() ? operationOf(props.inbox(), request) === undefined : (before ?? false),
  );
  const approval = computed(() => {
    const now = last();
    const state = now.state === "pending" ? decided() : now.state;
    const ended = gone() && state === "pending" ? "unavailable" : state;
    return mapOperationApprovalSlice({ ...now, state: ended });
  });
  const over = computed(() => approval().state !== "pending");

  const answer = async (decision: OperationApprovalDecision) => {
    if (over() || !answers() || busy()) return;
    busy.set(true);
    problem.set("");
    try {
      const state = await decideOperation(request.environmentId, request.id, decision);
      if (isDecided(state)) decided.set(state);
      else problem.set(DECISION_NOT_CONFIRMED);
    } catch {
      problem.set(DECISION_NOT_CONFIRMED);
    } finally {
      busy.set(false);
    }
  };
  const status = () => {
    const { state } = approval();
    if (over()) {
      const words = operationApprovalStatus(approval());
      const ask = state === "expired" || state === "unavailable";
      return ask ? `${words}. ${ASK_FOR_ANOTHER_REQUEST}` : words;
    }
    return answers() ? "" : notConnected(asked.computerName || "Its computer");
  };
  return (
    <Card
      request={request}
      title={asked.action}
      facts={<ApprovalFacts approval={mapOperationApprovalSlice(asked)} />}
      status={status}
      problem={problem}
    >
      {() =>
        over() ? (
          <CloseButton request={request} />
        ) : (
          <Answers
            no="Decline"
            disabled={() => busy() || !answers()}
            onAnswer={(approve) => void answer(approve ? "approve" : "decline")}
          />
        )
      }
    </Card>
  );
}
