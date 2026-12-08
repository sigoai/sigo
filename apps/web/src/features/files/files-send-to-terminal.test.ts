import { describe, expect, test, vi } from "vitest";

import {
  encodeGuardedPasteBytes,
  hasControlChangedToOther,
  joinRootAndRelativePath,
  sanitizeSingleLinePasteText,
  sendTextToTerminalTarget,
  type TerminalSendTarget,
} from "./files-send-to-terminal.ts";

describe("files-send-to-terminal (SIGO-431)", () => {
  test("sanitizeSingleLinePasteText strips CR, LF, and control characters so Enter is never sent", () => {
    expect(sanitizeSingleLinePasteText("src/app.ts:18-23")).toBe("src/app.ts:18-23");
    expect(sanitizeSingleLinePasteText("src/app.ts:18-23\r\n")).toBe("src/app.ts:18-23");
    expect(sanitizeSingleLinePasteText("a\nb\rc\x00d\x1b[201~e")).toBe("abcde");
    expect(sanitizeSingleLinePasteText("docs/中文文件.md:3-5")).toBe("docs/中文文件.md:3-5");
  });

  test("encodeGuardedPasteBytes wraps in DEC 2004 brackets only when bracketed mode is enabled and never emits 0x0d/0x0a", () => {
    const plain = encodeGuardedPasteBytes("apps/web/src/app.ts:1-4\n", false);
    expect(new TextDecoder().decode(plain)).toBe("apps/web/src/app.ts:1-4");
    expect(plain.includes(0x0d)).toBe(false);
    expect(plain.includes(0x0a)).toBe(false);

    const bracketed = encodeGuardedPasteBytes("apps/web/src/app.ts:1-4", true);
    expect(new TextDecoder().decode(bracketed)).toBe("\x1b[200~apps/web/src/app.ts:1-4\x1b[201~");
    expect(bracketed.includes(0x0d)).toBe(false);
    expect(bracketed.includes(0x0a)).toBe(false);
  });

  test("joinRootAndRelativePath joins POSIX and Windows root paths cleanly", () => {
    expect(joinRootAndRelativePath("/Users/dev/repo", "apps/web/src/app.ts")).toBe(
      "/Users/dev/repo/apps/web/src/app.ts",
    );
    expect(joinRootAndRelativePath("/Users/dev/repo/", "README.md")).toBe(
      "/Users/dev/repo/README.md",
    );
    expect(joinRootAndRelativePath("C:\\work\\repo", "src/index.ts")).toBe(
      "C:\\work\\repo\\src\\index.ts",
    );
    expect(joinRootAndRelativePath(undefined, "src/index.ts")).toBeUndefined();
  });

  test("hasControlChangedToOther distinguishes steady Observing from concurrent takeover", () => {
    // Steady Observing (same epoch, same holder): allowed to implicitly take over.
    expect(
      hasControlChangedToOther(
        { owner: "other", epoch: 3, holder: { kind: "device", name: "iPhone" } },
        { owner: "other", epoch: 3, holder: { kind: "device", name: "iPhone" } },
      ),
    ).toBe(false);

    // Self -> other takeover right before send: MUST abort.
    expect(
      hasControlChangedToOther(
        { owner: "self", epoch: 2 },
        { owner: "other", epoch: 3, holder: { kind: "device", name: "iPhone" } },
      ),
    ).toBe(true);

    // Other device A -> device B takeover right before send: MUST abort.
    expect(
      hasControlChangedToOther(
        { owner: "other", epoch: 3, holder: { kind: "device", name: "iPhone" } },
        { owner: "other", epoch: 4, holder: { kind: "device", name: "iPad" } },
      ),
    ).toBe(true);

    // None -> other takeover right before send: MUST abort.
    expect(
      hasControlChangedToOther(
        { owner: "none", epoch: 0 },
        { owner: "other", epoch: 1, holder: { kind: "device", name: "iPhone" } },
      ),
    ).toBe(true);
  });

  test("sendTextToTerminalTarget delegates to guardedPaste and surfaces sent / aborted / unavailable results", async () => {
    const guardedPaste = vi.fn(async () => ({ status: "sent" as const }));
    const target: TerminalSendTarget = {
      title: "SIGO-13 wrap-up",
      getControlSnapshot: () => ({ owner: "other", epoch: 5 }),
      guardedPaste,
    };

    const result = await sendTextToTerminalTarget(target, "src/a.ts:1-3\n", {
      expectedControl: { owner: "other", epoch: 5 },
    });
    expect(result).toEqual({ status: "sent", text: "src/a.ts:1-3" });
    expect(guardedPaste).toHaveBeenCalledWith("src/a.ts:1-3", {
      expectedControl: { owner: "other", epoch: 5 },
    });

    // If control shifted to another device before send, aborts without calling guardedPaste.
    guardedPaste.mockClear();
    const shiftedTarget: TerminalSendTarget = {
      title: "SIGO-13 wrap-up",
      getControlSnapshot: () => ({
        owner: "other",
        epoch: 6,
        holder: { kind: "device", name: "iPhone" },
      }),
      guardedPaste,
    };
    const aborted = await sendTextToTerminalTarget(shiftedTarget, "src/a.ts:1-3", {
      expectedControl: { owner: "self", epoch: 5 },
    });
    expect(aborted).toEqual({
      status: "aborted",
      reason: "taken_over",
      holderName: "iPhone",
    });
    expect(guardedPaste).not.toHaveBeenCalled();
  });
});
