import {
  createChannelManager,
  createCertifiedChannelConnector,
  openRelayCarrier,
  type ChannelManagerOptions,
  type RelayPhase,
} from "@sigo/relay/channel-client";
import { inboxChannelTopic } from "@sigo/terminals/client";
import { z } from "zod";

import {
  channelPortInputSchema,
  channelPortPhaseSchema,
  type CarrierCredential,
  type ChannelPort,
  type ChannelPortOutput,
  type ChannelScope,
} from "./channel-port.ts";
import { channelDeviceSigner, loadDeviceKey } from "./device-key.ts";

interface Binding {
  readonly key: string;
  readonly scope: ChannelScope;
  readonly owners: Set<Attachment>;
  readonly connect: ChannelManagerOptions["connect"];
  idle?: ReturnType<typeof setTimeout> | undefined;
}

interface Attachment {
  readonly id: string;
  readonly port: ChannelPort;
  readonly binding: Binding;
  readonly stop: (() => void)[];
  readonly pending: Map<string, (reply: CarrierCredential | undefined) => void>;
}

const claims = z.object({ sub: z.string(), iss: z.string(), exp: z.number() });
const IDLE_MS = 2_000;

function scopeKey(scope: ChannelScope) {
  return JSON.stringify([scope.service, scope.accountId, scope.environmentId]);
}

function authorizedCredential(scope: ChannelScope, value: CarrierCredential) {
  try {
    const payload = value.token.split(".")[1]?.replaceAll("-", "+").replaceAll("_", "/");
    if (!payload) return false;
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(payload), (byte) => byte.charCodeAt(0)),
    );
    const parsed = claims.parse(JSON.parse(json));
    return (
      parsed.sub === scope.accountId &&
      parsed.iss === scope.service &&
      parsed.exp * 1000 > Date.now()
    );
  } catch {
    return false;
  }
}

function send(port: ChannelPort, output: ChannelPortOutput) {
  port.postMessage(output);
}

function requestCredential(
  owner: Attachment,
  signal: AbortSignal,
): Promise<CarrierCredential | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const request = crypto.randomUUID();
    const finish = (result: CarrierCredential | undefined) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      owner.pending.delete(request);
      resolve(result);
    };
    const cancel = () => finish(undefined);
    const timeout = setTimeout(cancel, 5_000);
    owner.pending.set(request, finish);
    signal.addEventListener("abort", cancel, { once: true });
    send(owner.port, { kind: "credentials", id: owner.id, request });
  });
}

async function readCredential(binding: Binding, signal: AbortSignal) {
  const owners = [...binding.owners];
  const credential = await Promise.any(
    owners.map(async (owner) => {
      const result = await requestCredential(owner, signal);
      if (result && authorizedCredential(binding.scope, result)) return result;
      throw new Error("The attachment did not provide an Account credential.");
    }),
  );
  signal.throwIfAborted();
  return credential;
}

type ScopeConnect = (
  scope: ChannelScope,
  read: (signal: AbortSignal) => Promise<CarrierCredential>,
  mark: (phase: RelayPhase) => void,
) => ChannelManagerOptions["connect"];

const connectRelay: ScopeConnect = (scope, read, mark) => {
  let connect: ReturnType<typeof createCertifiedChannelConnector> | undefined;
  let credential: CarrierCredential;
  return async (_id, early, signal) => {
    const config = await read(signal);
    credential = config;
    if (!connect) {
      const keys = await loadDeviceKey(`device:${scope.service}:${scope.environmentId}`);
      signal.throwIfAborted();
      if (!keys) throw new Error("No existing device key for this Environment.");
      const device = await channelDeviceSigner(keys);
      connect = createCertifiedChannelConnector({
        ...scope,
        device,
        carrier(active) {
          const { carrier, paired } = openRelayCarrier(
            new URL(credential.relay),
            scope.environmentId,
            credential.token,
            active,
          );
          void paired.then(
            () => mark("carrier-connected"),
            () => {},
          );
          return carrier;
        },
      });
    }
    return connect(early, signal);
  };
};

/** All ports attached to a Worker share one manager entry per Service, Account and Environment. */
export function createChannelWorkerHost(
  connect: ScopeConnect = connectRelay,
): (port: ChannelPort) => void {
  const bindings = new Map<string, Binding>();
  const manager = createChannelManager({
    connect(key, intent, signal) {
      const binding = bindings.get(key);
      if (!binding) return Promise.reject(new Error("The Workbench scope is closed."));
      return binding.connect(binding.scope.environmentId, intent, signal);
    },
    mark,
  });

  function mark(key: string, phase: RelayPhase) {
    const binding = bindings.get(key);
    const parsed = channelPortPhaseSchema.safeParse(phase);
    if (!binding || !parsed.success) return;
    const at = performance.timeOrigin + performance.now();
    for (const owner of binding.owners)
      send(owner.port, { kind: "phase", id: owner.id, phase: parsed.data, at });
  }

  function bindingFor(scope: ChannelScope): Binding | undefined {
    const key = scopeKey(scope);
    const existing = bindings.get(key);
    if (existing) {
      if (existing.scope.identityPin !== scope.identityPin) return;
      clearTimeout(existing.idle);
      return existing;
    }
    const binding: Binding = {
      key,
      scope,
      owners: new Set(),
      connect: connect(
        scope,
        (signal) => readCredential(binding, signal),
        (phase) => {
          if (bindings.get(key) === binding) mark(key, phase);
        },
      ),
    };
    bindings.set(key, binding);
    return binding;
  }

  function retire(binding: Binding) {
    if (bindings.get(binding.key) !== binding) return;
    bindings.delete(binding.key);
    manager.disconnect(binding.key);
  }

  function detach(owner: Attachment) {
    const { binding } = owner;
    for (const callback of owner.pending.values()) callback(undefined);
    for (const stop of owner.stop) stop();
    binding.owners.delete(owner);
    if (binding.owners.size) return;
    binding.idle = setTimeout(() => retire(binding), IDLE_MS);
  }

  return (port) => {
    const attachments = new Map<string, Attachment>();
    port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      const parsed = channelPortInputSchema.safeParse(data);
      if (!parsed.success) return;
      const input = parsed.data;
      const owner = attachments.get(input.id);
      if (input.kind === "attach") {
        if (owner) return;
        const binding = bindingFor(input.scope);
        if (!binding) {
          send(port, { kind: "status", id: input.id, state: { status: "offline" } });
          return;
        }
        const { key } = binding;
        const created: Attachment = { id: input.id, port, binding, stop: [], pending: new Map() };
        attachments.set(input.id, created);
        binding.owners.add(created);
        created.stop.push(
          manager.observe(key, (state) => send(port, { kind: "status", id: input.id, state })),
          manager.subscribe(key, inboxChannelTopic, (state) =>
            send(port, { kind: "inbox", id: input.id, state }),
          ),
        );
        return;
      }
      if (!owner) return;
      if (input.kind === "credentials") owner.pending.get(input.request)?.(input.credential);
      if (input.kind === "probe" && bindings.get(owner.binding.key) === owner.binding)
        manager.probe(owner.binding.key);
      if (input.kind === "retire") retire(owner.binding);
      if (input.kind === "retire" || input.kind === "detach") {
        attachments.delete(input.id);
        detach(owner);
      }
    });
    port.addEventListener("close", () => {
      for (const owner of attachments.values()) detach(owner);
      attachments.clear();
    });
    port.start();
  };
}
