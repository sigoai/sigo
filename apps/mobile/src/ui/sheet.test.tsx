import { act, useEffect, type ComponentType, type ReactElement, type ReactNode } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { nativeSheetFake } from "../test/trueSheetFake.ts";
import { SheetPresenceProvider } from "./infra/sheet-presence/SheetPresenceProvider.tsx";
import { Sheet } from "./infra/sheet/Sheet.tsx";
import { SheetScrollView } from "./infra/sheet/SheetScrollView.tsx";
import type { SheetController, SheetOutcome } from "./infra/sheet/sheetSession.ts";
import { useExpandSheet } from "./infra/sheet/useExpandSheet.ts";
import { useSheet, useSheetWith } from "./infra/sheet/useSheet.ts";
import { SheetHeader } from "./patterns/sheet-header/SheetHeader.tsx";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ height: 800, width: 390 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ surfaceCanvas: "#000000" }),
}));

const Probe = "Probe" as unknown as ComponentType<Record<string, unknown>>;
const flush = () => act(async () => Promise.resolve());

let controllers: Record<string, SheetController<string>> = {};

function Owned({ name, children }: { name: string; children?: ReactNode }) {
  const sheet = useSheet<string>();
  useEffect(() => {
    controllers[name] = sheet;
  });
  return (
    <Sheet controller={sheet} testID={name}>
      {children ?? <SheetScrollView testID={`${name}-body`} />}
    </Sheet>
  );
}

function render(node: ReactElement) {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(<SheetPresenceProvider>{node}</SheetPresenceProvider>));
  return renderer;
}

function byTestID(container: TestInstance, testID: string): TestInstance | undefined {
  return container.queryAll((element) => element.props.testID === testID)[0];
}

function track<T>(promise: Promise<SheetOutcome<T>>) {
  const record: { outcome?: SheetOutcome<T>; settlements: number } = { settlements: 0 };
  void promise.then((outcome) => {
    record.outcome = outcome;
    record.settlements += 1;
  });
  return record;
}

beforeEach(() => {
  vi.useRealTimers();
  controllers = {};
  nativeSheetFake.autoSettle = false;
  nativeSheetFake.reset();
  nativeSheetFake.autoSettle = false;
});

describe("Sheet", () => {
  it("allows separate Mobile roots to present sheets independently", async () => {
    const left = render(<Owned name="left" />);
    const right = render(<Owned name="right" />);
    const first = track(controllers.left!.present());
    await flush();
    await act(async () => nativeSheetFake.sheet("left").completePresent());
    const second = track(controllers.right!.present());
    await flush();
    expect(nativeSheetFake.sheet("left").dismissCalls).toBe(0);
    expect(nativeSheetFake.sheet("right").presentCalls).toBe(1);
    await act(async () => left.unmount());
    expect(first).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
    expect(second.settlements).toBe(0);
    await act(async () => right.unmount());
    expect(second).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
  });

  it("settles a waiting sheet once when detached and ignores its obsolete native events", async () => {
    const renderer = render(
      <>
        <Owned name="source" />
        <Owned name="waiting" />
      </>,
    );
    const first = track(controllers.source!.present());
    await flush();
    await act(async () => nativeSheetFake.sheet("source").completePresent());
    const stale = nativeSheetFake.sheet("waiting");
    const waiting = track(controllers.waiting!.present());
    await flush();
    expect(stale.presentCalls).toBe(0);
    expect(nativeSheetFake.sheet("source").dismissCalls).toBe(1);
    await act(async () => renderer.unmount());
    await act(async () => stale.emitDidDismiss());
    expect(first).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
    expect(waiting).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
  });

  it("presents again while a full page still covers the screen of the sheet", async () => {
    vi.useFakeTimers();
    const renderer = render(<Owned name="list" />);
    const native = nativeSheetFake.sheet("list");
    const result = track(controllers.list!.present());
    await flush();
    await act(async () => native.failPresent(new Error("No presenting view controller found")));
    expect(native.presentCalls).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(native.presentCalls).toBe(2);
    await act(async () => native.completePresent());
    expect(byTestID(renderer.container, "list-body")).toBeDefined();
    expect(result.settlements).toBe(0);
    await act(async () => renderer.unmount());
  });

  it("stops trying when it is taken away, and gives up in the end", async () => {
    vi.useFakeTimers();
    const refused = new Error("No presenting view controller found");
    const renderer = render(<Owned name="list" />);
    const native = nativeSheetFake.sheet("list");
    const refuse = async () => {
      await act(async () => native.failPresent(refused));
      await act(() => vi.advanceTimersByTimeAsync(100));
    };
    const first = track(controllers.list!.present());
    await flush();
    for (let tries = 0; tries < 20; tries += 1) await refuse();
    expect(first).toEqual({ outcome: { status: "failed", error: refused }, settlements: 1 });

    const calls = native.presentCalls;
    const second = track(controllers.list!.present());
    await flush();
    await act(async () => native.failPresent(refused));
    await act(async () => renderer.unmount());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(native.presentCalls).toBe(calls + 1);
    expect(second).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
  });

  it("present 才挂 body；确认后等原生关闭完成才结算 confirmed", async () => {
    const renderer = render(<Owned name="terminal" />);
    expect(byTestID(renderer.container, "terminal-body")).toBeUndefined();

    const result = track(controllers.terminal!.present());
    await flush();
    expect(byTestID(renderer.container, "terminal-body")).toBeDefined();

    await act(async () => nativeSheetFake.sheet("terminal").completePresent());
    act(() => controllers.terminal!.confirm("accepted"));
    await flush();
    expect(nativeSheetFake.sheet("terminal").dismissCalls).toBe(1);
    expect(result.settlements).toBe(0);

    await act(async () => nativeSheetFake.sheet("terminal").completeDismiss());
    expect(result).toEqual({ outcome: { status: "confirmed", value: "accepted" }, settlements: 1 });
    expect(byTestID(renderer.container, "terminal-body")).toBeUndefined();

    await act(async () => renderer.unmount());
  });

  it("用户下拉关闭 = cancelled，结果恰好一次", async () => {
    const renderer = render(<Owned name="confirm" />);
    const result = track(controllers.confirm!.present());
    await flush();
    await act(async () => nativeSheetFake.sheet("confirm").completePresent());
    await act(async () => nativeSheetFake.sheet("confirm").userDismiss());

    expect(result).toEqual({ outcome: { status: "cancelled" }, settlements: 1 });
    act(() => controllers.confirm!.cancel());
    await flush();
    expect(result.settlements).toBe(1);

    await act(async () => renderer.unmount());
  });

  it("content / large 映射到原生 detent", async () => {
    function Sized() {
      const content = useSheet();
      const large = useSheet();
      return (
        <>
          <Sheet controller={content} testID="content">
            {null}
          </Sheet>
          <Sheet controller={large} size="large" testID="large">
            {null}
          </Sheet>
        </>
      );
    }
    const renderer = render(<Sized />);
    expect(nativeSheetFake.sheet("content").detents).toEqual(["auto"]);
    expect(nativeSheetFake.sheet("large").detents).toEqual([1]);
    await act(async () => renderer.unmount());
  });
});

it("a header leaves room for the grabber, and only where there is one", async () => {
  for (const [size, height] of [
    ["two-detent", 72],
    ["content", 64],
  ] as const) {
    function Owner() {
      const sheet = useSheet<string>();
      useEffect(() => {
        controllers.headed = sheet;
      });
      return (
        <Sheet controller={sheet} size={size} testID="headed">
          <SheetHeader title="Settings" />
        </Sheet>
      );
    }
    const renderer = render(<Owner />);
    void controllers.headed!.present();
    await flush();
    await act(async () => nativeSheetFake.sheet("headed").completePresent());
    const heights = renderer.container
      .queryAll(({ props }) => props.style?.height !== undefined)
      .map(({ props }) => props.style.height);
    // The bar itself, and the room that the content keeps for it.
    expect(heights.filter((each) => each === height)).toHaveLength(2);
    await act(async () => renderer.unmount());
  }
});

describe("useExpandSheet", () => {
  function Tall() {
    useExpandSheet();
    return <Probe testID="tall" />;
  }

  it.each([
    ["two-detent", 1],
    ["content", 0],
  ] as const)(
    "content that needs the height gets it in a sheet of size %s",
    async (size, index) => {
      function Owner() {
        const sheet = useSheet<string>();
        useEffect(() => {
          controllers.tall = sheet;
        });
        return (
          <Sheet controller={sheet} size={size} testID="tall-sheet">
            <Tall />
          </Sheet>
        );
      }
      const renderer = render(<Owner />);
      void controllers.tall!.present();
      await flush();
      await act(async () => nativeSheetFake.sheet("tall-sheet").completePresent());
      expect(nativeSheetFake.sheet("tall-sheet").detentIndex).toBe(index);
      await act(async () => renderer.unmount());
    },
  );
});

describe("useSheetWith", () => {
  it("主体在 body 挂载前已提交；在场时再次 present 被谢绝", async () => {
    let subjectSheet: ReturnType<typeof useSheetWith<string, void>> | null = null;
    function SubjectOwned() {
      const sheet = useSheetWith<string>();
      useEffect(() => {
        subjectSheet = sheet;
      });
      return (
        <Sheet controller={sheet.controller} testID="subject">
          <Probe testID="subject-body" subject={sheet.subject} />
        </Sheet>
      );
    }
    const renderer = render(<SubjectOwned />);

    const first = track(subjectSheet!.present("request-1"));
    await flush();
    expect(byTestID(renderer.container, "subject-body")?.props.subject).toBe("request-1");
    await act(async () => nativeSheetFake.sheet("subject").completePresent());

    const second = track(subjectSheet!.present("request-2"));
    await flush();
    expect(second.outcome).toEqual({ status: "declined" });
    expect(byTestID(renderer.container, "subject-body")?.props.subject).toBe("request-1");

    act(() => subjectSheet!.controller.cancel());
    await act(async () => nativeSheetFake.sheet("subject").completeDismiss());
    expect(first.outcome).toEqual({ status: "cancelled" });

    await act(async () => renderer.unmount());
  });
});
