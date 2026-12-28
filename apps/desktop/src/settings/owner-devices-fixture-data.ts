import { type Accessor, signal } from "nsh";
import type {
  ComputerConflictSnapshot,
  ComputerEntrySnapshot,
  ComputersSnapshot,
  OwnerDevice,
  OwnerDevices,
  SigoDevicesModule,
  TakePlaceResult,
  WaitingSliceVm,
} from "sigo-native";

import { makeFixtureWaiting } from "../shell/fixture-snapshots.ts";
import type { ComputerActions } from "./ComputersGroup.tsx";

const DAY_MS = 86_400_000;

function computer(
  environmentId: string,
  name: string,
  rest: Partial<ComputerEntrySnapshot> = {},
): ComputerEntrySnapshot {
  return {
    environmentId,
    name,
    isSelf: false,
    development: false,
    status: "online",
    serviceOnline: true,
    generation: "g1",
    verificationCode: "",
    pendingExpiresAtMs: 0,
    statusMessage: "",
    actions: { canCreate: true, canRemove: false },
    spaces: [],
    terminalCount: 0,
    ...rest,
  };
}

const phone = (id: string, rest: Partial<OwnerDevice>): OwnerDevice => ({
  id,
  kind: "phone",
  addedWithTicket: true,
  addedAtMs: new Date(2026, 10, 2).getTime(),
  online: true,
  confirmed: true,
  ...rest,
});

const signedInAgain = (entry: ComputerEntrySnapshot): ComputerEntrySnapshot => ({
  ...entry,
  generation: "g2",
});

export function makeComputersFixture(
  computers: ComputerEntrySnapshot[] = [
    computer("env-local", "MacBook Pro", { isSelf: true }),
    computer("env-tokyo", "vps-tokyo"),
    computer("env-offline", "home-mini", {
      status: "offline",
      serviceOnline: false,
      actions: { canCreate: false, canRemove: true },
      lastSeenAtMs: Date.now() - 3 * DAY_MS,
    }),
  ],
): ComputersSnapshot {
  return {
    signedIn: true,
    listed: true,
    quota: 3,
    activeEnvironmentId: "env-local",
    activeSpaceId: "",
    activePaneId: "",
    activeTerminalId: "",
    navigation: {
      opening: false,
      openingEnvironmentId: "",
      canGoBack: false,
      canGoForward: false,
    },
    removeConfirmEnvironmentId: "",
    removeConfirmName: "",
    computers,
    settingsOnly: [],
    inbox: [],
  };
}

/** `view=development`: a release build next to the instances of two worktrees. */
export function makeDevelopmentComputersFixture(): ComputersSnapshot {
  return {
    ...makeComputersFixture([
      computer("env-local", "MacBook Pro", { isSelf: true }),
      computer("env-tokyo", "vps-tokyo"),
    ]),
    quota: 10,
    settingsOnly: [
      computer("env-main", "MacBook Pro (main)", { development: true }),
      computer("env-worktree", "MacBook Pro (feat-sigo-13)", {
        development: true,
        status: "offline",
        serviceOnline: false,
        actions: { canCreate: false, canRemove: true },
        lastSeenAtMs: Date.now() - 2 * DAY_MS,
      }),
    ],
  };
}

/** The states the board does not draw: a computer that waits for approval, and one that refused. */
export function makeOtherComputersFixture(): ComputersSnapshot {
  return makeComputersFixture([
    computer("env-local", "MacBook Pro", { isSelf: true }),
    computer("env-tokyo", "vps-tokyo", {
      status: "pending_approval",
      verificationCode: "K7QM-2XFD",
    }),
    computer("env-refused", "build-box", { status: "refused" }),
  ]);
}

const conflict = (rest: Partial<ComputerConflictSnapshot>): ComputerConflictSnapshot => ({
  kind: "listedTwice",
  otherName: "MacBook Pro 2",
  otherGeneration: "g-other",
  otherOnline: true,
  replaced: false,
  atSignIn: false,
  ...rest,
});
const others = [computer("env-mini", "Mac mini"), computer("env-tokyo", "vps-tokyo")];

/** `view=listedTwice`: both Sigos of this computer are in the account. */
export function makeListedTwiceFixture(): ComputersSnapshot {
  return {
    ...makeComputersFixture([
      computer("env-local", "MacBook Pro", { isSelf: true }),
      computer("env-other", "MacBook Pro 2"),
      ...others,
    ]),
    quota: 0,
    conflict: conflict({}),
  };
}

/** `view=notInAccount`: the other Sigo has the place, or left it when `gone`. */
export function makeNotInAccountFixture(gone = false): ComputersSnapshot {
  return {
    ...makeComputersFixture([
      computer("env-local", "MacBook Pro", { isSelf: true, generation: "" }),
      ...(gone ? [] : [computer("env-other", "MacBook Pro")]),
      ...others,
    ]),
    conflict: conflict({
      kind: "notInAccount",
      replaced: true,
      otherName: gone ? "" : "MacBook Pro",
      otherGeneration: gone ? "" : "g-other",
    }),
  };
}

/** `view=updateBy`: a computer that has not said what it is, on a Service that has a day for it. */
export function makeUpdateByFixture(): ComputersSnapshot {
  return makeComputersFixture([
    computer("env-local", "MacBook Pro", { isSelf: true }),
    computer("env-mini", "Mac mini", { updateBy: "2027-01-24" }),
    computer("env-tokyo", "vps-tokyo", {
      status: "offline",
      serviceOnline: false,
      lastSeenAtMs: Date.now() - 3 * DAY_MS,
      updateBy: "2027-01-24",
    }),
  ]);
}

export interface DevicesFixture {
  readonly source: SigoDevicesModule;
  readonly computers: Accessor<ComputersSnapshot>;
  readonly waiting: Accessor<WaitingSliceVm>;
  readonly computerActions: ComputerActions;
  readonly calls: Accessor<readonly string[]>;
  /** What the next decision reports: performed, or changed since it was shown. */
  readonly accept: (accepts: boolean) => void;
  readonly reconnect: () => void;
}

export interface DevicesFixtureOptions {
  readonly approval?: boolean;
  readonly newDevice?: boolean;
  readonly revoked?: boolean;
  readonly unreachable?: boolean;
  readonly computers?: ComputersSnapshot;
  /** A device waits here, and another one on `vps-tokyo`. */
  readonly elsewhere?: boolean;
  /** How the first removal ends. A second one works. */
  readonly removal?: "failed" | "linkChanged" | "pending" | "removing";
  /** How the first replacement ends. A second one works. */
  readonly replace?: "failed" | "changed" | "full" | "replacing";
}

/** The Host daemon's device list and the account's computers, in memory. */
export function createDevicesFixture(options: DevicesFixtureOptions = {}): DevicesFixture {
  const nowMs = Date.now();
  const calls = signal<readonly string[]>([]);
  const log = (call: string) => calls.set([...calls(), call]);
  let reachable = !options.unreachable;
  let accepts = true;
  let state: OwnerDevices = {
    askBeforeConnecting: options.approval ?? false,
    approvals: options.approval
      ? [
          {
            deviceId: "pixel",
            name: "Pixel 8",
            kind: "phone",
            code: "K7QM-2XFD",
            expiresAtMs: nowMs + 9 * 60_000,
          },
        ]
      : [],
    devices: [
      phone("iphone", { name: "iPhone 17 Pro" }),
      ...(options.approval
        ? []
        : [phone("pixel", { name: "Pixel 8", confirmed: !options.newDevice })]),
      phone("chrome", {
        name: "Chrome on work computer",
        kind: "browser",
        addedWithTicket: false,
        online: false,
        lastActiveAtMs: nowMs - 3 * DAY_MS,
      }),
    ],
    revoked:
      options.revoked === false
        ? []
        : [{ id: "old-phone-0123456789abcdef", revokedAtMs: new Date(2026, 9, 14).getTime() }],
  };

  function decide(call: string, next: () => OwnerDevices): Promise<boolean> {
    log(call);
    if (!accepts) return Promise.resolve(false);
    state = next();
    return Promise.resolve(true);
  }
  const without = (id: string) => state.devices.filter((device) => device.id !== id);
  const answered = (id: string) => state.approvals.filter((request) => request.deviceId !== id);
  const revoke = (id: string): OwnerDevices => ({
    ...state,
    devices: without(id),
    revoked: [...state.revoked, { id: `${id}-0123456789abcdef`, revokedAtMs: nowMs }],
  });

  const asks = (environmentId: string, computerName: string, deviceId: string, name: string) => ({
    key: `device:${environmentId}:${deviceId}`,
    since: nowMs,
    place: "terminals" as const,
    name,
    agent: "",
    device: {
      environmentId,
      computerName,
      deviceId,
      name,
      kind: "phone",
      code: "M4TR-9ZKP",
      expiresAtMs: nowMs + 9 * 60_000,
    },
  });
  const waiting = signal<WaitingSliceVm>({
    ...makeFixtureWaiting({ terminals: options.elsewhere ? 2 : 0 }),
    things: options.elsewhere
      ? [
          asks("env-local", "MacBook Pro", "pixel", "Pixel 8"),
          asks("env-tokyo", "vps-tokyo", "ipad", "iPad mini"),
        ]
      : [],
  });
  const decideOn = (call: string, id: string) => {
    log(call);
    if (accepts) {
      const things = waiting().things.filter(({ device }) => device?.deviceId !== id);
      waiting.set({ ...waiting(), things });
    }
    return Promise.resolve(accepts);
  };

  const computers = signal(options.computers ?? makeComputersFixture());
  let removal = options.removal;
  let { replace } = options;
  const update = (change: (list: readonly ComputerEntrySnapshot[]) => ComputerEntrySnapshot[]) => {
    const now = computers();
    computers.set({
      ...now,
      computers: change(now.computers),
      settingsOnly: change(now.settingsOnly),
    });
    return Promise.resolve(computers());
  };

  /** The real list is published again during an attempt and on every later refresh. */
  const publish = () => void update((list) => [...list]);

  return {
    calls,
    computers,
    waiting,
    accept: (next) => {
      accepts = next;
    },
    reconnect: () => {
      reachable = true;
    },
    source: {
      list: () => (reachable ? Promise.resolve(state) : Promise.reject(new Error("offline"))),
      confirm: (id) =>
        decide(`confirm:${id}`, () => ({
          ...state,
          devices: state.devices.map((d) => (d.id === id ? { ...d, confirmed: true } : d)),
        })),
      revoke: (id, name) => decide(`revoke:${id}:${name}`, () => revoke(id)),
      revokeNow: (id) => decide(`revokeNow:${id}`, () => revoke(id)),
      restore: (id) =>
        decide(`restore:${id}`, () => ({
          ...state,
          revoked: state.revoked.filter((d) => d.id !== id),
        })),
      approve: (id, code) =>
        decide(`approve:${id}:${code}`, () => ({ ...state, approvals: answered(id) })),
      deny: (id) => decide(`deny:${id}`, () => ({ ...state, approvals: answered(id) })),
      approveOn: (environmentId, id, code) =>
        decideOn(`approveOn:${environmentId}:${id}:${code}`, id),
      denyOn: (environmentId, id) => decideOn(`denyOn:${environmentId}:${id}`, id),
      setAskBeforeConnecting: (ask) =>
        decide(`ask:${ask}`, () => ({ ...state, askBeforeConnecting: ask })),
    },
    computerActions: {
      refresh: () => Promise.resolve(computers()),
      retryComputer: (id) => {
        log(`retry:${id}`);
        return Promise.resolve(computers());
      },
      takeAccountPlace: (replaces) => {
        log(`take:${replaces}`);
        const outcome = replace;
        replace = undefined;
        const result: TakePlaceResult = { outcome: "done", otherName: "", otherGeneration: "" };
        publish();
        setTimeout(() => {
          publish();
          log("refreshed");
        }, 50);
        if (outcome === "replacing") return new Promise(() => {});
        if (outcome === "changed")
          return Promise.resolve({ outcome, otherName: "Studio", otherGeneration: "g-next" });
        if (outcome) return Promise.resolve({ ...result, outcome });
        computers.set({
          ...computers(),
          conflict: null,
          computers: computers().computers.filter((c) => c.environmentId !== "env-other"),
        });
        return Promise.resolve(result);
      },
      requestRemoveComputer: () => Promise.resolve(computers()),
      confirmRemoveComputer: (id) => {
        log(`remove:${id}`);
        const outcome = removal;
        removal = undefined;
        if (outcome === "removing") return new Promise(() => {});
        if (outcome === "pending") return Promise.reject(new Error("409: unlink_pending"));
        if (outcome === "failed") return Promise.reject(new Error("offline"));
        if (outcome === "linkChanged") {
          void update((list) => list.map((c) => (c.environmentId === id ? signedInAgain(c) : c)));
          return Promise.reject(new Error("precondition failed"));
        }
        return update((list) => list.filter((c) => c.environmentId !== id));
      },
    },
  };
}
