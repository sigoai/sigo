// @vitest-environment node
// DOM-free: the mount decisions of a terminal stream are taken from plain facts, with no document, view, or channel.
import { describe, expect, test } from "vitest";

import { StreamMountPolicy } from "./stream-mount-policy.ts";

const local = () => new StreamMountPolicy({ remote: false, peek: false });
const relay = () => new StreamMountPolicy({ remote: true, peek: false });
const peek = (remote = false) => new StreamMountPolicy({ remote, peek: true });

describe("StreamMountPolicy", () => {
  test("a local layout pane mounts at once and joins background presize", () => {
    const policy = local();
    expect(policy.lease(false)).toBeUndefined();
    expect(policy.attachOnStart({ leaseMounted: undefined, drawing: false })).toBe(true);
    expect(policy.presizes).toBe(true);
  });

  test("a relayed pane leases a mount, prepares on a pending switch, and skips presize", () => {
    const policy = relay();
    expect(policy.lease(false)).toEqual({ prepare: true, visible: false });
    expect(policy.presizes).toBe(false);
  });

  test("a relayed pane outside the mount policy waits unless it is drawn", () => {
    const policy = relay();
    expect(policy.attachOnStart({ leaseMounted: false, drawing: false })).toBe(false);
    expect(policy.attachOnStart({ leaseMounted: false, drawing: true })).toBe(true);
    expect(policy.attachOnStart({ leaseMounted: true, drawing: false })).toBe(true);
  });

  test("a visible relayed Peek marks its lease visible and never prepares", () => {
    expect(peek(true).lease(true)).toEqual({ prepare: false, visible: true });
    expect(peek(true).lease(false)).toEqual({ prepare: false, visible: false });
    expect(peek().presizes).toBe(false);
  });

  test("a pane with a shown screen keeps it while remounting", () => {
    expect(relay().retainsScreen({ screen: true, view: true })).toBe(true);
    expect(relay().retainsScreen({ screen: true, view: false })).toBe(false);
    expect(relay().retainsScreen({ screen: false, view: true })).toBe(false);
    expect(local().retainsScreen({ screen: true, view: true, reconnecting: true })).toBe(true);
    expect(local().retainsScreen({ screen: true, view: true })).toBe(false);
  });

  test("only Peek keeps the final screen of an ended terminal", () => {
    expect(peek().retainsFinalScreen).toBe(true);
    expect(local().retainsFinalScreen).toBe(false);
  });

  test("a relayed unmount for the mount limit or an external unmount remounts later", () => {
    expect(relay().unmounted("limit", true)).toEqual({ kind: "remount-later" });
    expect(relay().unmounted("unmounted", false)).toEqual({ kind: "remount-later" });
  });

  test("Peek finishes on a terminal that ended", () => {
    expect(peek().unmounted("terminal_ended", true)).toEqual({ kind: "finish-peek" });
  });

  test("other unmounts close with unavailable or closed status and expire hidden panes", () => {
    expect(local().unmounted("terminal_ended", true)).toEqual({
      kind: "close",
      status: "unavailable",
      expireHidden: false,
    });
    expect(local().unmounted("terminal_unavailable", false)).toEqual({
      kind: "close",
      status: "unavailable",
      expireHidden: true,
    });
    expect(local().unmounted("limit", true)).toEqual({
      kind: "close",
      status: "closed",
      expireHidden: false,
    });
  });

  test("a relayed stream end clears the screen on revocation or session end and remounts otherwise", () => {
    expect(relay().ended("access_revoked", true)).toEqual({ kind: "clear", revoked: true });
    expect(relay().ended("session_ended", true)).toEqual({ kind: "clear", revoked: false });
    expect(relay().ended("core_swapped", true)).toEqual({ kind: "remount-later" });
  });

  test("a local connection drop remounts while revoked access expires the stream", () => {
    expect(local().ended("access_revoked", false)).toEqual({ kind: "close", expireHidden: true });
    expect(local().ended("closed", true)).toEqual({ kind: "remount-later" });
    expect(local().unmounted("core_unavailable", true)).toEqual({ kind: "remount-later" });
  });

  test("remount backoff doubles from 150 ms up to 8 s and resets once a first screen arrives", () => {
    const policy = relay();
    const delays = Array.from({ length: 8 }, () => policy.nextRetryDelay());
    expect(delays).toEqual([150, 300, 600, 1200, 2400, 4800, 8000, 8000]);
    policy.firstScreen();
    expect(policy.nextRetryDelay()).toBe(150);
  });
});
