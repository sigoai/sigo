import { createStreamingTextSmoother } from "@sigo/streaming-render";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

test("reveals a burst in even steps and catches up by 300ms", () => {
  const smoother = createStreamingTextSmoother();

  const text = "0123456789012345678901234567890";
  smoother.append(text, 0);

  expect(smoother.read(0)).toEqual({ text: "0", pending: true });
  expect(smoother.read(100)).toEqual({ text: "01234567890", pending: true });
  expect(smoother.read(200)).toEqual({ text: "012345678901234567890", pending: true });
  expect(smoother.read(300)).toEqual({ text, pending: false });
});

test("catches up immediately when the turn ends", () => {
  const smoother = createStreamingTextSmoother();

  smoother.append("Unfinished answer", 0);
  expect(smoother.read(0)).toEqual({ text: "U", pending: true });

  smoother.finish();
  expect(smoother.read(1)).toEqual({ text: "Unfinished answer", pending: false });
});

test.each(["replay", "hidden", "reduced-motion"] as const)(
  "flushes queued text and shows new text immediately in %s mode",
  (mode) => {
    const smoother = createStreamingTextSmoother();

    smoother.append("Existing text", 0);
    expect(smoother.read(0)).toEqual({ text: "E", pending: true });

    smoother.setMode(mode);
    expect(smoother.read(1)).toEqual({ text: "Existing text", pending: false });
    smoother.append(" and a burst", 2);
    expect(smoother.read(2)).toEqual({ text: "Existing text and a burst", pending: false });

    smoother.setMode("live");
    smoother.append(" now", 3);
    expect(smoother.read(3)).toEqual({ text: "Existing text and a burst ", pending: true });
  },
);

test.each([true, false])(
  "reveals whole graphemes across chunks (Intl.Segmenter available: %s)",
  (native) => {
    if (!native) vi.stubGlobal("Intl", {});
    const smoother = createStreamingTextSmoother();

    smoother.append("漢字e", 0);
    expect(smoother.read(0).text).toBe("漢");
    smoother.append("\u0301🇨", 1);
    smoother.append("🇳👩", 2);
    smoother.append("🏽‍💻\ud83d", 3);
    expect(smoother.read(20).text).toBe("漢字");
    expect(smoother.read(40).text).toBe("漢字e\u0301");
    expect(smoother.read(60).text).toBe("漢字e\u0301🇨🇳");
    expect(smoother.read(80)).toEqual({ text: "漢字e\u0301🇨🇳👩🏽‍💻", pending: false });
    smoother.append("\ude03!", 100);
    expect(smoother.read(100)).toEqual({ text: "漢字e\u0301🇨🇳👩🏽‍💻😃", pending: true });
    expect(smoother.read(120)).toEqual({ text: "漢字e\u0301🇨🇳👩🏽‍💻😃!", pending: false });
  },
);

test("extends the last visible grapheme when a combining mark arrives later", () => {
  const smoother = createStreamingTextSmoother();
  smoother.append("e", 0);
  expect(smoother.read(0).text).toBe("e");

  smoother.append("\u0301x", 5);
  expect(smoother.read(5).text).toBe("e\u0301x");
});

test("keeps each overlapping burst within its own reveal deadline", () => {
  const smoother = createStreamingTextSmoother();
  const first = "a".repeat(31);
  const second = "b".repeat(21);
  smoother.append(first, 0);
  smoother.append(second, 100);

  expect(smoother.read(200).text).toMatch(/^a+$/);
  const atFirstDeadline = smoother.read(300).text;
  expect(atFirstDeadline).toMatch(/^a{31}b+$/);
  expect(smoother.read(350).text.length).toBeGreaterThan(atFirstDeadline.length);
  expect(smoother.read(400)).toEqual({ text: first + second, pending: false });
});

test("paces bursts with the same arrival time instead of jumping at the deadline", () => {
  const smoother = createStreamingTextSmoother();
  const first = "a".repeat(16);
  const second = "b".repeat(16);

  smoother.append(first, 0);
  smoother.append(second, 0);

  expect(smoother.read(200).text).toMatch(/^a{16}b+$/);
  expect(smoother.read(250).pending).toBe(true);
  expect(smoother.read(300)).toEqual({ text: first + second, pending: false });
});

test("new text is fresh for 300 ms, and text that did not stream in never is", () => {
  const smoother = createStreamingTextSmoother();
  smoother.setMode("replay");
  smoother.append("Known. ", 0);
  smoother.read(0);
  expect(smoother.fresh(0)).toBe(0);
  smoother.setMode("live");
  smoother.append("New", 1000);
  expect(smoother.read(1100).text).toBe("Known. New");
  expect(smoother.fresh(1100)).toBe(3);
  expect(smoother.fresh(1310)).toBe(2);
  expect(smoother.fresh(1400)).toBe(0);
  smoother.append(" words", 1400);
  smoother.setMode("reduced-motion");
  smoother.read(1400);
  expect(smoother.fresh(1400)).toBe(0);
});
