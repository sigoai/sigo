import type { LarkAccount, LarkSetup, PairingCode } from "../contract.ts";
import {
  LARK_CALLBACK,
  LARK_CONSOLE,
  LARK_EVENTS,
  LARK_PERMISSIONS,
  LARK_PERMISSIONS_IMPORT,
  LARK_WHOLE_GROUP,
  larkPages,
} from "../lark-console.ts";

/** Where the owner is in the setup of Lark. The first two steps are open together. */
export type LarkStep =
  | { name: "larkConnect" }
  | { name: "larkFinish"; account: LarkAccount }
  | { name: "larkPair"; account: LarkAccount };

/** What Sigo read of a step in Lark: done, not found yet, or nothing it is allowed to read. */
export type LarkMark = "checked" | "open" | "unseen";

/** A mark in words, for whoever does not see it. */
export const LARK_MARK_LABELS: Readonly<Record<LarkMark, string>> = {
  checked: "Checked",
  open: "Not done yet",
  unseen: "Sigo cannot check this",
};

export interface LarkTask {
  readonly name: string;
  readonly mark: LarkMark;
  readonly detail: string;
  /** The detail says what is wrong. */
  readonly bad?: boolean;
  /** Names to search for in the console, each copied with a press. */
  readonly names?: readonly string[];
  readonly url: string;
}

export interface LarkPairing {
  readonly kind: "pair";
  readonly ask: string;
  /** Absent until the computer has made one. */
  readonly code?: {
    /** As the owner reads it, in two groups. */
    readonly shown: string;
    readonly digits: string;
    /** Opens the chat with the Bot. It is also what the QR code holds. */
    readonly url: string;
  };
  readonly hint: string;
  readonly scan: string;
  /** The same on a phone, which cannot scan its own screen. */
  readonly scanOnPhone: string;
}

export type LarkStepBody =
  | {
      readonly kind: "create";
      readonly console: string;
      /** The permissions, in the form that the console imports. */
      readonly permissions: string;
      readonly note: string;
    }
  | {
      readonly kind: "connect";
      readonly appId: string;
      readonly appSecret: string;
      readonly editAppId: (value: string) => void;
      readonly editAppSecret: (value: string) => void;
      readonly help: string;
      readonly refused: boolean;
    }
  | {
      readonly kind: "finish";
      /** Said when Sigo cannot read all it would tick. */
      readonly cannot?: string;
      readonly tasks: readonly LarkTask[];
    }
  | LarkPairing;

export interface LarkSetupStep {
  readonly name: string;
  readonly note?: string;
  /** `passed` is behind the owner without having been checked as a whole. */
  readonly mark: "now" | "later" | "done" | "passed";
  /** Goes back to it. */
  readonly show?: (() => void) | undefined;
  readonly body?: LarkStepBody;
}

export interface LarkSetupButton {
  readonly label: string;
  readonly press: () => void;
  readonly disabled?: boolean;
  /** Where the button leads, beside what a press does. */
  readonly url?: string;
  /** What a press puts on the clipboard. */
  readonly copies?: string;
}

/** The whole dialog of one step. Web and the phone only draw it. */
export interface LarkSetupView {
  readonly title: string;
  /** Said on a phone under the title, while there is work left in Lark's console. */
  readonly leadOnPhone?: string;
  readonly steps: readonly LarkSetupStep[];
  /** What the owner accepts with the first press of `Connect`. */
  readonly terms?: string;
  readonly progress?: string;
  readonly failure?: string;
  readonly plain: LarkSetupButton;
  readonly filled?: LarkSetupButton;
}

/** What Lark or the computer answered to the last press of `Connect`. */
export type LarkConnectProblem =
  | { readonly kind: "refused" }
  | { readonly kind: "other"; readonly text: string };

/** The code that counts now. It is replaced before it expires. */
export interface LarkPairingCode {
  readonly code: PairingCode | undefined;
  /** The last try to get one failed, and another follows. */
  readonly failed: boolean;
}

export interface LarkSetupState {
  readonly botName: string;
  readonly computerName: string;
  readonly offline: boolean;
  readonly busy: boolean;
  readonly appId: string;
  readonly appSecret: string;
  readonly problem: LarkConnectProblem | undefined;
  readonly pairing: LarkPairingCode;
}

export interface LarkSetupActions {
  readonly editAppId: (value: string) => void;
  readonly editAppSecret: (value: string) => void;
  readonly connect: () => void;
  readonly tryAgain: () => void;
  readonly go: (step: LarkStep) => void;
  readonly close: () => void;
}

const STEPS = ["Create the app", "Connect", "Finish in Lark", "Pair"] as const;
const EASIER_ON_COMPUTER = "Lark's console is easier on a computer. You can do this in Sigo there.";
const PUBLISH_AGAIN = "Then publish a new version.";
const TICKS_LATER = "Sigo ticks this when the version is published.";

function permissionsTask(missing: readonly string[] | undefined, url: string): LarkTask {
  const task = { name: "Import the permissions", url };
  if (!missing) return { ...task, mark: "unseen", detail: "In Permissions & Scopes." };
  if (missing.length === 0)
    return { ...task, mark: "checked", detail: `All ${LARK_PERMISSIONS.length} are granted.` };
  if (missing.length === LARK_PERMISSIONS.length)
    return { ...task, mark: "open", detail: TICKS_LATER };
  const optional = missing.length === 1 && missing[0] === LARK_WHOLE_GROUP;
  return {
    name: missing.length === 1 ? "Add the missing permission" : "Add the missing permissions",
    url,
    mark: "open",
    names: missing,
    ...(optional
      ? { detail: "Without it, every message in a group needs a mention." }
      : { detail: PUBLISH_AGAIN, bad: true }),
  };
}

function eventsTask(version: LarkSetup["version"], url: string): LarkTask {
  const task = { name: "Add three events", url, names: LARK_EVENTS };
  if (!version) return { ...task, mark: "unseen", detail: "In Event configuration." };
  if (version.state !== "published") return { ...task, mark: "open", detail: TICKS_LATER };
  const missing = version.missingEvents;
  if (missing.length === 0)
    return {
      name: task.name,
      url,
      mark: "checked",
      detail: `All three are in version ${version.name}.`,
    };
  return {
    name: missing.length === 1 ? "Add the missing event" : "Add the missing events",
    url,
    mark: "open",
    names: missing,
    detail: PUBLISH_AGAIN,
    bad: true,
  };
}

function publishTask(version: LarkSetup["version"], url: string): LarkTask {
  const task = { name: "Publish a version", url };
  switch (version?.state) {
    case "published":
      return { ...task, mark: "checked", detail: `Version ${version.name} is published.` };
    case "waiting":
      return {
        ...task,
        mark: "open",
        detail: `Version ${version.name} waits for your Lark administrator. You can close this and pair when it is approved.`,
      };
    case "refused":
      return {
        ...task,
        mark: "open",
        detail: `Your Lark administrator refused version ${version.name}. Change it and publish again.`,
        bad: true,
      };
    case "none":
    case undefined:
      return {
        ...task,
        mark: version ? "open" : "unseen",
        detail: "Do this last. The changes above count from then on.",
      };
  }
}

function finishBody(account: LarkAccount): Extract<LarkStepBody, { kind: "finish" }> {
  const { setup } = account;
  const pages = larkPages(account);
  const cannot =
    !setup || setup.version
      ? undefined
      : setup.missingPermissions
        ? "Sigo can read only the permissions of this app. That is fine: go on when you have done these."
        : "Sigo cannot read this app yet, so nothing is ticked. That is fine: go on when you have done these.";
  return {
    kind: "finish",
    ...(cannot && { cannot }),
    tasks: [
      permissionsTask(setup?.missingPermissions, pages.permissions),
      {
        name: "Receive events through persistent connection",
        mark: "unseen",
        detail: "Sigo cannot check this. Your code in step 4 shows that it works.",
        url: pages.events,
      },
      eventsTask(setup?.version, pages.events),
      {
        name: "Receive callbacks through persistent connection",
        mark: "unseen",
        detail: "Sigo cannot check this. Without it, the buttons in Lark do nothing.",
        names: [LARK_CALLBACK],
        url: pages.callbacks,
      },
      publishTask(setup?.version, pages.versions),
    ],
  };
}

/** The four steps with the owner at one of them, which is open. */
function steps(
  now: 1 | 3 | 4,
  bodies: Partial<Record<number, LarkStepBody>>,
  account?: LarkAccount,
  showFinish?: () => void,
): LarkSetupStep[] {
  return STEPS.map((name, index) => {
    const number = index + 1;
    const body = bodies[number];
    if (body) return { name, mark: "now", body };
    if (number > now) return { name, mark: "later" };
    if (number === 3)
      return {
        name,
        mark: "passed",
        note: "not all checked",
        show: showFinish,
      };
    if (number === 2 && account) return { name, mark: "done", note: `as ${account.name}` };
    return { name, mark: "done" };
  });
}

function connectView(state: LarkSetupState, actions: LarkSetupActions): LarkSetupView {
  const { botName, computerName, offline, busy, appId, appSecret, problem } = state;
  const refused = problem?.kind === "refused";
  const failure = offline
    ? `Wake ${computerName} or turn it on, then try again.`
    : problem?.kind === "other"
      ? problem.text
      : undefined;
  return {
    title: `Connect ${botName} to Lark`,
    leadOnPhone: EASIER_ON_COMPUTER,
    steps: steps(1, {
      1: {
        kind: "create",
        console: LARK_CONSOLE,
        permissions: LARK_PERMISSIONS_IMPORT,
        note: `Lark sends ${computerName} all messages of ${botName}'s groups. Sigo discards what is neither for ${botName} nor in its threads.`,
      },
      2: {
        kind: "connect",
        appId,
        appSecret,
        editAppId: actions.editAppId,
        editAppSecret: actions.editAppSecret,
        refused,
        help: refused
          ? "Lark refused this App ID and App Secret. Copy both again from Credentials & Basic Info."
          : `Both are in Credentials & Basic Info. The App Secret stays on ${computerName}.`,
      },
    }),
    terms: `Use this app for ${botName} only: a second program would take some of its messages. Lark keeps your messages, also after you remove it here, and they are not end-to-end encrypted. Anyone with your Lark account can speak to ${botName} as you, read what it can read and start work in a new Worktree.`,
    ...(failure && { failure }),
    plain: { label: "Cancel", press: actions.close, disabled: busy },
    filled: offline
      ? { label: "Try again", press: actions.tryAgain }
      : {
          label: busy ? "Connecting..." : "Connect",
          press: actions.connect,
          disabled: busy || !appId.trim() || !appSecret.trim(),
        },
  };
}

function finishView(
  account: LarkAccount,
  { botName }: LarkSetupState,
  actions: LarkSetupActions,
): LarkSetupView {
  const { setup } = account;
  const body = finishBody(account);
  const later = { label: "Finish later", press: actions.close };
  // No check locks the way: the code is the proof.
  const go = {
    label: "Continue",
    press: () => actions.go({ name: "larkPair", account }),
  };
  const waiting = setup?.version?.state === "waiting";
  const unreadable = setup && !setup.version && !setup.missingPermissions;
  const complete = setup && body.tasks.every(({ mark }) => mark !== "open");
  return {
    title: `Connect ${botName} to Lark`,
    ...(!waiting && { leadOnPhone: EASIER_ON_COMPUTER }),
    steps: steps(3, { 3: body }, account),
    ...(!waiting && !unreadable && !complete && { progress: "Sigo checks every few seconds" }),
    plain: waiting ? go : later,
    filled: waiting ? later : go,
  };
}

function pairView(
  account: LarkAccount,
  { botName, computerName, pairing }: LarkSetupState,
  actions: LarkSetupActions,
): LarkSetupView {
  const { code, failed } = pairing;
  const body: LarkPairing = {
    kind: "pair",
    ask: `Send this code to ${botName} in Lark. Whoever sends it first becomes its owner there.`,
    ...(code && {
      code: {
        shown: `${code.code.slice(0, 3)} ${code.code.slice(3)}`,
        digits: code.code,
        url: code.url,
      },
    }),
    hint: "Open in Lark copies it too. It changes after 10 minutes.",
    scan: `Scan to open the chat with ${botName} on your phone.`,
    scanOnPhone: `Scan with another phone to open the chat with ${botName} there.`,
  };
  return {
    title: `Connect ${botName} to Lark`,
    steps: steps(4, { 4: body }, account, () => actions.go({ name: "larkFinish", account })),
    ...(failed
      ? {
          failure: `Could not get a code from ${computerName}. Check its connection. Sigo tries again by itself.`,
        }
      : { progress: code ? "Waiting for your code" : "Getting a code" }),
    plain: { label: "Finish later", press: actions.close },
    filled: {
      label: "Open in Lark",
      press: () => undefined,
      ...(code ? { url: code.url, copies: code.code } : { disabled: true }),
    },
  };
}

/** `Continue` and `Connect` lead on; nothing that Sigo could or could not read stops them. */
export function larkSetupView(
  step: LarkStep,
  state: LarkSetupState,
  actions: LarkSetupActions,
): LarkSetupView {
  switch (step.name) {
    case "larkConnect":
      return connectView(state, actions);
    case "larkFinish":
      return finishView(step.account, state, actions);
    case "larkPair":
      return pairView(step.account, state, actions);
  }
}

/** What the row of an account that is not finished says is next. */
export function nextInLark(setup: LarkSetup | undefined): string {
  const missing = setup?.missingPermissions?.length ?? 0;
  const version = setup?.version;
  if (version?.state === "refused")
    return `Your Lark administrator refused version ${version.name}. Change it in Lark and publish again.`;
  if (version?.state === "published" && version.missingEvents.length > 0)
    return `Next in Lark: add the missing ${version.missingEvents.length === 1 ? "event" : "events"} and publish a new version.`;
  if (version?.state === "published" || (missing > 0 && missing < LARK_PERMISSIONS.length))
    return "Next in Lark: add the missing permissions and publish a new version.";
  if (version || missing > 0) return "Next in Lark: publish a version.";
  return "Next: finish the steps in Lark.";
}
