import { randomUUID } from "node:crypto";

import type { ControlHolder, InboxHandler, TerminalControlEvent } from "../contract.ts";
import { MAX_VIEWERS } from "../contract.ts";
import {
  MAX_CONTROL_RECORDS,
  type Observer,
  type TerminalObservers,
} from "./terminal-control-types.ts";

export function release(
  group: TerminalObservers,
  lease: NonNullable<TerminalObservers["lease"]>,
  observers: Map<string, Observer>,
  replied: Map<string, ControlHolder>,
): boolean {
  if (group.lease !== lease) return false;
  delete group.lease;
  group.generation = randomUUID();
  lease.controller.abort();
  publish(group, observers, replied);
  return true;
}

export function publish(
  group: TerminalObservers,
  observers: Map<string, Observer>,
  replied: Map<string, ControlHolder>,
): void {
  for (const streamId of group.streams)
    observers.get(streamId)?.publish(controlEvent(group, streamId, observers, replied));
}

/** All parties observing this terminal, one entry per access session (in order of opening). */
export function localViewers(
  group: TerminalObservers,
  observers: Map<string, Observer>,
  except?: string,
): Map<string, ControlHolder> {
  const viewers = new Map<string, ControlHolder>();
  for (const streamId of group.streams) {
    const observer = observers.get(streamId);
    if (observer?.visible && observer.session !== except && !viewers.has(observer.session))
      viewers.set(observer.session, observer.viewer);
  }
  return viewers;
}

export function controlEvent(
  group: TerminalObservers,
  streamId: string,
  observers: Map<string, Observer>,
  replied: Map<string, ControlHolder>,
): TerminalControlEvent {
  const viewerPresence = presence(group, streamId, observers);
  return viewerPresence.length
    ? { ...control(group, streamId, observers, replied), viewers: viewerPresence }
    : control(group, streamId, observers, replied);
}

/** Other parties currently observing this terminal besides the stream receiving this event (one entry per access session). */
export function presence(
  group: TerminalObservers,
  streamId: string,
  observers: Map<string, Observer>,
): ControlHolder[] {
  const session = observers.get(streamId)?.session;
  return [...localViewers(group, observers, session).values()].slice(0, MAX_VIEWERS);
}

export function control(
  group: TerminalObservers,
  streamId: string,
  observers: Map<string, Observer>,
  replied: Map<string, ControlHolder>,
): TerminalControlEvent {
  const lease = group.lease;
  const observer = observers.get(streamId);
  const visibilityRevision = observer?.visibilityRevision;
  const version = {
    kind: "control",
    streamId,
    generation: group.generation,
    ...(visibilityRevision && { visibilityRevision }),
  } as const;
  if (lease?.active && !lease.suspended)
    return lease.streamId === streamId
      ? { ...version, owner: "self" }
      : { ...version, owner: "other", holder: lease.holder };
  const replyHolder = replied.get(group.key);
  if (replyHolder) return { ...version, owner: "other", holder: replyHolder };
  return { ...version, owner: "none" };
}

export function recordHandler(
  records: Map<string, InboxHandler>,
  key: string,
  record: InboxHandler,
): void {
  records.delete(key);
  records.set(key, record);
  if (records.size > MAX_CONTROL_RECORDS) {
    const oldest = records.keys().next();
    if (!oldest.done) records.delete(oldest.value);
  }
}
