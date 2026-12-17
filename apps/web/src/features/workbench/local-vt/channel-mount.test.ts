import type { ControlHolder, ControlRecord, UpstreamRecord } from "@sigo/terminals/contract";
import { afterEach, expect, test, vi } from "vitest";

import { ChannelMount, TAKE_RECEIPT_TIMEOUT_MS } from "./channel-mount.ts";
import type { FromChannel } from "./channel-protocol.ts";

// Per-mount control takeover and sizing in the data-channel worker (SIGO-291, ADR-0016 rev): take + RESIZE is sent as one record without waiting for a receipt,
// and local display reflows immediately to the new size; inputs before epoch confirmation are queued and sent in order with the new epoch once confirmed.
// Assertions only observe the mount's three external effects: upstream records sent to Host daemon, messages posted to main thread, and local engine grid.

const other: ControlHolder = { kind: "device", name: "手机" };
const REFERENCE = { environmentId: "env-1", coreId: "core-1", terminalId: "t7" };

function setup(options: { revision?: number | undefined } = { revision: 2 }) {
  const sent: UpstreamRecord[] = [];
  const posted: FromChannel[] = [];
  const engine: { cols: number; rows: number }[] = [];
  const channel = { revision: options.revision };
  const mount = new ChannelMount(7, true, REFERENCE, {
    send: (record) => sent.push(record),
    post: (message) => posted.push(message),
    mountEngine: (grid) => engine.push(grid),
    resizeEngine: (grid) => engine.push(grid),
    revision: () => channel.revision,
  });
  const control = (
    owner: "none" | "self" | "other",
    epoch: number,
    extra: { takeId?: number; take?: ControlRecord["take"] } = {},
  ) =>
    mount.control({
      kind: "control",
      mountId: 7,
      epoch,
      takeId: extra.takeId ?? 0,
      take: extra.take ?? "none",
      viewers: [],
      ...(owner === "other" ? { owner, holder: other } : { owner }),
    });
  const receipt = (
    seq: number,
    reason?: "stale_epoch" | "not_held" | "unavailable" | "unmounted",
  ) =>
    mount.receipt(
      reason
        ? { kind: "input_receipt", mountId: 7, seq, result: "rejected", reason }
        : { kind: "input_receipt", mountId: 7, seq, result: "accepted" },
    );
  const seqs = () => sent.flatMap((record) => (record.kind === "input" ? [record.seq] : []));
  const inputs = () =>
    sent.flatMap((record) =>
      record.kind === "input" ? [`${record.epoch}:${new TextDecoder().decode(record.data)}`] : [],
    );
  const grids = () => posted.flatMap((m) => (m.t === "grid" ? [[m.cols, m.rows]] : []));
  return { mount, sent, posted, engine, control, receipt, seqs, inputs, grids, channel };
}

const bytes = (text: string) => new TextEncoder().encode(text);

test("切到别人持有的终端：接管加 RESIZE 一条记录发出，本地画面当场按窗格尺寸 reflow，不等回执", () => {
  const { mount, sent, engine, control, grids } = setup();
  mount.size(80, 24);
  control("other", 1);
  expect(engine).toEqual([{ cols: 80, rows: 24 }]);

  mount.take(1, { cols: 120, rows: 40 });
  expect(sent).toEqual([{ kind: "take", mountId: 7, takeId: 1, cols: 120, rows: 40 }]);
  // Receipt has not arrived yet, but engine and view already have this pane's size.
  expect(engine.at(-1)).toEqual({ cols: 120, rows: 40 });
  expect(grids().at(-1)).toEqual([120, 40]);

  // Core reports the old size again before receipt (output while other device still holds control): local display does not revert.
  mount.size(80, 24);
  expect(engine.at(-1)).toEqual({ cols: 120, rows: 40 });
});

test("代次确认前的输入排队，回执到后按原顺序带新代次发出", () => {
  const { mount, control, inputs } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.take(1, { cols: 120, rows: 40 });
  mount.input(bytes("a"));
  mount.input(bytes("b"));
  expect(inputs()).toEqual([]);
  // Another device acted meanwhile (epoch changed, but not our receipt): stay queued.
  control("other", 2);
  mount.input(bytes("c"));
  expect(inputs()).toEqual([]);
  control("self", 3, { takeId: 1, take: "taken" });
  mount.input(bytes("d"));
  expect(inputs()).toEqual(["3:a", "3:b", "3:c", "3:d"]);
});

test("接管被拒：排队的输入丢弃并报没发出，本地画面退回 PTY 尺寸", () => {
  const { mount, posted, engine, control, inputs, grids } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.take(1, { cols: 120, rows: 40 });
  mount.input(bytes("xy"));
  control("other", 2, { takeId: 1, take: "conflict" });
  expect(inputs()).toEqual([]);
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 2 });
  expect(engine.at(-1)).toEqual({ cols: 80, rows: 24 });
  expect(grids().at(-1)).toEqual([80, 24]);
});

test("接管成功后 PTY 跟上本地尺寸：本地先定的尺寸让位给 core 回报，之后照常跟 PTY", () => {
  const { mount, engine, control } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.take(1, { cols: 120, rows: 40 });
  control("self", 2, { takeId: 1, take: "taken" });
  mount.size(120, 40);
  const settled = engine.length;
  // Later another device takes control and resizes to its dimensions: display tracks their PTY (other side pads).
  control("other", 3);
  mount.size(90, 30);
  expect(engine.slice(settled)).toEqual([{ cols: 90, rows: 30 }]);
});

test("本端持有时改尺寸：本地先 reflow，拖动中途回报的旧尺寸不把画面拉回去", () => {
  const { mount, sent, engine, control } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.resize({ cols: 100, rows: 30 });
  mount.resize({ cols: 110, rows: 32 });
  expect(sent.filter((r) => r.kind === "resize").map((r) => r.kind === "resize" && r.cols)).toEqual(
    [100, 110],
  );
  expect(engine.at(-1)).toEqual({ cols: 110, rows: 32 });
  mount.size(100, 30);
  expect(engine.at(-1)).toEqual({ cols: 110, rows: 32 });
  mount.size(110, 32);
  expect(engine.at(-1)).toEqual({ cols: 110, rows: 32 });
});

test("别人持有的可见终端不发尺寸：后台挂着与窗格变化都不抢", () => {
  const { mount, sent, engine, control } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.resize({ cols: 100, rows: 30 });
  mount.setVisible(false);
  mount.resize({ cols: 100, rows: 30 });
  expect(sent.filter((r) => r.kind === "resize")).toEqual([]);
  expect(engine).toEqual([{ cols: 80, rows: 24 }]);
});

test("没有输入权也没在接管时输入不写，报没发出", () => {
  const { mount, sent, posted, control } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.input(bytes("z"));
  expect(sent).toEqual([]);
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 1 });
});

// SIGO-300: every input has a receipt. Rejected items are not dropped: on stale_epoch or not_held, ask main thread to retake per ADR-0016 and resend in order after receipt;
// report unsent (shown in pane) if resending fails, never silently.

test("每条输入带按挂载递增的序号", () => {
  const { mount, control, seqs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("a"));
  mount.input(bytes("b"));
  expect(seqs()).toEqual([1, 2]);
});

test("代次过期被拒：被拒那条和之后在途的输入留下，请主线程重新接管，回执到后按原顺序重发一次，新输入排在后面", () => {
  const { mount, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("a"));
  mount.input(bytes("b"));
  mount.input(bytes("c"));
  receipt(1);
  receipt(2, "stale_epoch");
  // Next item in the same epoch will also be rejected: already in resend queue, do not request retake again.
  receipt(3, "stale_epoch");
  expect(posted.filter((message) => message.t === "retake")).toEqual([{ t: "retake", mountId: 7 }]);
  // User pressed another key before main thread took control: queues behind the resent items.
  control("other", 2);
  mount.input(bytes("d"));
  mount.take(4, { cols: 80, rows: 24 });
  control("self", 3, { takeId: 4, take: "taken" });
  expect(inputs()).toEqual(["1:a", "1:b", "1:c", "3:b", "3:c", "3:d"]);
  expect(posted.some((message) => message.t === "unsent")).toBe(false);
});

test("被拒时已有接管在途：不再请求接管，排在那次回执之后重发", () => {
  const { mount, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("a"));
  mount.take(2, { cols: 80, rows: 24 });
  mount.input(bytes("b"));
  receipt(1, "not_held");
  control("self", 2, { takeId: 2, take: "taken" });
  expect(inputs()).toEqual(["1:a", "2:a", "2:b"]);
  expect(posted.some((message) => message.t === "retake")).toBe(false);
});

test("重发后又被拒、写不进终端、挂载已不在：不再重试，报没发出", () => {
  const { mount, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("ab"));
  receipt(1, "stale_epoch");
  mount.take(2, { cols: 80, rows: 24 });
  control("self", 2, { takeId: 2, take: "taken" });
  expect(inputs()).toEqual(["1:ab", "2:ab"]);
  receipt(2, "not_held");
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 2 });
  mount.input(bytes("xyz"));
  receipt(3, "unavailable");
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 3 });
  expect(posted.filter((message) => message.t === "retake")).toHaveLength(1);
});

test("主线程接管不了（窗格已不可见）：等重发的输入丢弃并报没发出", () => {
  const { mount, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("a"));
  receipt(1, "stale_epoch");
  mount.input(bytes("bc"));
  mount.dropUnsent();
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 3 });
  control("self", 2);
  mount.input(bytes("d"));
  expect(inputs()).toEqual(["1:a", "2:d"]);
});

test("挂载结束时已发出未回执的输入结果未知（SIGO-260）：报 unknown、不报没发出，也不重放", () => {
  const { mount, posted, control, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("ab"));
  mount.end();
  expect(posted).toContainEqual({ t: "unknown", mountId: 7, bytes: 2 });
  expect(posted.some((message) => message.t === "unsent")).toBe(false);
  expect(inputs()).toEqual(["1:ab"]);
});

test("reports an unknown write outcome without taking control or resending", () => {
  const { mount, sent, posted, control, inputs } = setup();
  mount.size(80, 24);
  control("self", 1);
  mount.input(bytes("abc"));
  mount.receipt({
    kind: "input_receipt",
    mountId: 7,
    seq: 1,
    result: "rejected",
    reason: "outcome_unknown",
  });
  expect(posted).toContainEqual({ t: "unknown", mountId: 7, bytes: 3 });
  expect(posted.some((message) => message.t === "retake" || message.t === "unsent")).toBe(false);
  expect(inputs()).toEqual(["1:abc"]);
  expect(sent.filter((record) => record.kind === "take")).toEqual([]);
});

const png = (size: number) => ({
  t: "image" as const,
  mountId: 7,
  pasteId: 3,
  type: "image/png" as const,
  data: new Uint8Array(size),
  bracketed: false,
});
const images = (sent: UpstreamRecord[]) =>
  sent.flatMap((record) =>
    record.kind === "image" ? [[record.epoch, record.seq, record.offset, record.last]] : [],
  );

test("图片分片带序号并逐片回执；代次过期被拒时整张图放回，重新接管后从头重发一次", () => {
  const { mount, sent, posted, control, receipt } = setup();
  mount.size(80, 24);
  control("self", 2);
  mount.image(png(32 * 1024 + 1));
  expect(images(sent)).toEqual([
    [2, 1, 0, false],
    [2, 2, 32 * 1024, true],
  ]);
  receipt(1);
  receipt(2, "stale_epoch");
  expect(posted.filter((m) => m.t === "retake")).toHaveLength(1);
  // Late receipt for the same image no longer counts and does not report paste failure.
  receipt(2, "stale_epoch");
  mount.take(4, { cols: 80, rows: 24 });
  control("self", 3, { takeId: 4, take: "taken" });
  expect(images(sent).slice(2)).toEqual([
    [3, 3, 0, false],
    [3, 4, 32 * 1024, true],
  ]);
  expect(posted.filter((m) => m.t === "paste")).toEqual([]);
});

test("图片重发后又被拒或写不进：报粘贴没写入，同图其余分片的回执不再重复报", () => {
  const { mount, posted, control, receipt } = setup();
  mount.size(80, 24);
  control("self", 2);
  mount.image(png(32 * 1024 + 1));
  receipt(1, "unavailable");
  receipt(2, "unavailable");
  expect(posted.filter((m) => m.t === "paste")).toEqual([
    { t: "paste", mountId: 7, pasteId: 3, result: "rejected" },
  ]);
  expect(posted.filter((m) => m.t === "retake")).toEqual([]);
});

afterEach(() => {
  vi.useRealTimers();
});

test("接管回执迟迟不到：超时后排队的输入报没发出，迟到的 taken 不再把它们发出去", () => {
  vi.useFakeTimers();
  const { mount, posted, control, inputs } = setup();
  mount.size(80, 24);
  control("none", 1);
  mount.take(1, { cols: 120, rows: 40 });
  mount.input(bytes("ab"));
  vi.advanceTimersByTime(TAKE_RECEIPT_TIMEOUT_MS - 1);
  expect(posted.filter((m) => m.t === "unsent")).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(posted.filter((m) => m.t === "unsent")).toEqual([{ t: "unsent", mountId: 7, bytes: 2 }]);
  control("self", 2, { takeId: 1, take: "taken" });
  expect(inputs()).toEqual([]);
});

test("回执按时到达时不触发超时", () => {
  vi.useFakeTimers();
  const { mount, posted, control } = setup();
  mount.size(80, 24);
  control("none", 1);
  mount.take(1, { cols: 120, rows: 40 });
  mount.input(bytes("a"));
  control("self", 2, { takeId: 1, take: "taken" });
  vi.advanceTimersByTime(TAKE_RECEIPT_TIMEOUT_MS * 2);
  expect(posted.filter((m) => m.t === "unsent")).toEqual([]);
});

test("打开挂载：按可见性发 mount 记录", () => {
  const { mount, sent } = setup();
  mount.open();
  expect(sent).toEqual([{ kind: "mount", mountId: 7, visible: true, reference: REFERENCE }]);
});

test("引擎重建后重新挂流：卸下再挂上同一挂载，旧流迟到的 unmounted 与输出不算数，持有过的请主线程重新接管", () => {
  const { mount, sent, posted, control } = setup();
  mount.open();
  mount.size(80, 24);
  control("self", 2);
  sent.length = 0;
  mount.restart();
  expect(sent).toEqual([
    { kind: "unmount", mountId: 7 },
    { kind: "mount", mountId: 7, visible: true, reference: REFERENCE },
  ]);
  // Old stream bytes must not be written into the rebuilt blank terminal.
  expect(mount.accepts("output")).toBe(false);
  // Unmount reply is swallowed; mount remains active.
  expect(mount.unmounted()).toBe(false);
  expect(mount.accepts("output")).toBe(true);
  // First control on new stream: this client no longer holds control, ask main thread to retake per ADR-0016.
  control("none", 1);
  expect(posted.filter((m) => m.t === "retake")).toHaveLength(1);
  // Subsequent unmounted is real.
  expect(mount.unmounted()).toBe(true);
});

test("引擎重建时本端没持有：重新挂流后不请求接管", () => {
  const { mount, posted, control } = setup();
  mount.open();
  mount.size(80, 24);
  control("other", 2);
  mount.restart();
  mount.unmounted();
  control("other", 1);
  expect(posted.filter((m) => m.t === "retake")).toEqual([]);
});

const KITTY_OK = bytes("\x1b_Gi=31;OK\x1b\\");
const answers = (sent: UpstreamRecord[]) =>
  sent.flatMap((record) => (record.kind === "reply" ? [`${record.epoch}:${record.seq}`] : []));

test("query answers (SIGO-353): only the holder sends them; observers, a pending take, and another holder drop them", () => {
  const { mount, sent, control, receipt } = setup();
  mount.size(80, 24);
  control("none", 1);
  mount.answer(KITTY_OK);
  control("other", 2);
  mount.answer(KITTY_OK);
  expect(answers(sent)).toEqual([]);

  // A take is in flight: the answer belongs to output this client saw before holding, so it is not sent (and not queued).
  mount.take(1, { cols: 80, rows: 24 });
  mount.answer(KITTY_OK);
  control("self", 3, { takeId: 1, take: "taken" });
  expect(answers(sent)).toEqual([]);

  mount.answer(KITTY_OK);
  expect(answers(sent)).toEqual(["3:1"]);
  receipt(1);
  // Lost control again: later answers are dropped.
  control("other", 4);
  mount.answer(KITTY_OK);
  expect(answers(sent)).toEqual(["3:1"]);
});

test("query answers across a handoff (SIGO-353): a rejected answer is dropped, never resent, and never triggers a retake; queued input still is", () => {
  const { mount, sent, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("other", 1);
  mount.take(1, { cols: 80, rows: 24 });
  control("self", 2, { takeId: 1, take: "taken" });
  mount.answer(KITTY_OK);
  mount.input(bytes("a"));
  expect(answers(sent)).toEqual(["2:1"]);
  expect(inputs()).toEqual(["2:a"]);

  // Another client took over before both arrived: the answer is rejected and dropped; the input is put back and a retake is requested.
  receipt(1, "stale_epoch");
  expect(posted.filter((message) => message.t === "retake")).toEqual([]);
  receipt(2, "stale_epoch");
  expect(posted.filter((message) => message.t === "retake")).toHaveLength(1);
  control("other", 3);
  mount.take(2, { cols: 80, rows: 24 });
  control("self", 4, { takeId: 2, take: "taken" });
  expect(inputs()).toEqual(["2:a", "4:a"]);
  expect(answers(sent)).toEqual(["2:1"]);
  // Neither the dropped answer nor an unknown outcome reaches the user as unsent or unknown input.
  mount.answer(KITTY_OK);
  mount.end();
  expect(posted.filter((message) => message.t === "unsent" || message.t === "unknown")).toEqual([
    { t: "unknown", mountId: 7, bytes: 1 },
  ]);
});

test("query answers and cell pixels wait for a revision-2 Host daemon (SIGO-353): an old Host daemon never sees records it would reject", () => {
  const { mount, sent, control, channel } = setup({ revision: undefined });
  mount.open();
  mount.setCell(18, 36);
  mount.size(80, 24);
  mount.take(1, { cols: 80, rows: 24 });
  control("self", 1, { takeId: 1, take: "taken" });
  mount.answer(KITTY_OK);
  // hello from a revision-1 Host daemon.
  channel.revision = 1;
  mount.negotiated();
  mount.answer(KITTY_OK);
  expect(sent.filter((record) => record.kind === "cell" || record.kind === "reply")).toEqual([]);

  // The same client on a revision-2 Host daemon: cell pixels go once per value and again for a fresh stream.
  channel.revision = 2;
  mount.negotiated();
  mount.setCell(18, 36);
  mount.answer(KITTY_OK);
  mount.setCell(20, 40);
  mount.open();
  expect(
    sent.flatMap((record) =>
      record.kind === "cell"
        ? [`${record.width}x${record.height}`]
        : record.kind === "reply"
          ? ["reply"]
          : [],
    ),
  ).toEqual(["18x36", "reply", "20x40", "20x40"]);
});

test("colors wait for a revision-7 Host daemon, go once per value, and again on a fresh stream", () => {
  const { mount, sent, channel } = setup({ revision: 6 });
  const dark = { fg: 0xededef, bg: 0x1d1d23, cursor: 0xededef };
  const light = { fg: 0x18181b, bg: 0xf9f9fa, cursor: 0x18181b };
  const colors = () => sent.filter((record) => record.kind === "colors");
  mount.open();
  mount.setCell(18, 36);
  mount.setColors(dark);
  // A revision-6 Host daemon decodes strictly: it gets the cell but never a colors record.
  expect(sent.filter((record) => record.kind === "cell")).toHaveLength(1);
  expect(colors()).toEqual([]);

  channel.revision = 7;
  mount.negotiated();
  mount.setColors({ ...dark });
  mount.setColors(light);
  mount.open();
  expect(colors()).toEqual([
    { kind: "colors", mountId: 7, ...dark },
    { kind: "colors", mountId: 7, ...light },
    { kind: "colors", mountId: 7, ...light },
  ]);
  // The fresh stream also gets the cell again, after its mount record.
  expect(sent.slice(-3).map((record) => record.kind)).toEqual(["mount", "cell", "colors"]);
});

test.each([
  { revision: 3, local: true, timed: true },
  { revision: 2, local: true, timed: false },
  { revision: undefined, local: true, timed: false },
  { revision: 3, local: undefined, timed: false },
] as const)(
  "Dev HUD sends timestamp requests only on compatible local channels ($revision, $local)",
  ({ revision, local, timed }) => {
    const { mount, control, sent, posted } = setup({ revision });
    control("self", 1);
    mount.input(bytes("a"));
    expect(sent.at(-1)).toEqual({ kind: "input", mountId: 7, epoch: 1, seq: 1, data: bytes("a") });
    expect(posted.some(({ t }) => t === "traceSent")).toBe(false);
    expect(mount.traceOutput()).toBeUndefined();

    mount.input(bytes("b"), 42, local);
    expect(sent.at(-1)).toEqual({
      kind: "input",
      mountId: 7,
      epoch: 1,
      seq: 2,
      data: bytes("b"),
      ...(timed && { trace: true }),
    });
    expect(mount.traceOutput()).toEqual([42]);
    expect(mount.traceOutput()).toBeUndefined();
    const writtenAt = 1770000000000.5;
    mount.receipt({
      kind: "input_receipt",
      mountId: 7,
      seq: 2,
      result: "accepted",
      ...(timed && { writtenAt }),
    });
    expect(posted).toContainEqual({
      t: "traceReceipt",
      mountId: 7,
      trace: 42,
      at: timed ? writtenAt : undefined,
    });
  },
);

test("guarded input (SIGO-431): resolves accepted when held, aborts without retake on stale_epoch or take conflict", () => {
  const { mount, posted, control, receipt, inputs } = setup();
  mount.size(80, 24);
  control("other", 1);

  // Observing -> implicit take -> accepted guarded input.
  mount.take(1, { cols: 80, rows: 24 });
  mount.guardedInput(101, bytes("src/app.ts:4-8"));
  expect(inputs()).toEqual([]);
  control("self", 2, { takeId: 1, take: "taken" });
  expect(inputs()).toEqual(["2:src/app.ts:4-8"]);
  receipt(1);
  expect(posted.filter((m) => m.t === "guardedInput")).toEqual([
    { t: "guardedInput", mountId: 7, guardedId: 101, result: "accepted" },
  ]);

  // Another device takes over right before Host daemon sees our next guarded input -> stale_epoch aborts WITHOUT retake or resend.
  mount.guardedInput(102, bytes("src/app.ts:10-12"));
  expect(inputs()).toEqual(["2:src/app.ts:4-8", "2:src/app.ts:10-12"]);
  receipt(2, "stale_epoch");
  expect(posted.filter((m) => m.t === "retake")).toEqual([]);
  expect(posted.filter((m) => m.t === "guardedInput")).toEqual([
    { t: "guardedInput", mountId: 7, guardedId: 101, result: "accepted" },
    { t: "guardedInput", mountId: 7, guardedId: 102, result: "aborted" },
  ]);

  // Concurrent take conflict while guarded input is queued -> discards without sending any bytes.
  control("other", 3);
  mount.take(2, { cols: 80, rows: 24 });
  mount.guardedInput(103, bytes("src/app.ts:20-25"));
  control("other", 4, { takeId: 2, take: "conflict" });
  expect(inputs()).toEqual(["2:src/app.ts:4-8", "2:src/app.ts:10-12"]);
  expect(posted.findLast((m) => m.t === "guardedInput")).toEqual({
    t: "guardedInput",
    mountId: 7,
    guardedId: 103,
    result: "aborted",
  });
});

test("an older Host daemon never receives a file upload record", () => {
  const { mount, control, sent, posted } = setup({ revision: 3 });
  control("self", 5);
  mount.uploadFile({
    t: "fileUpload",
    mountId: 7,
    pasteId: 20,
    epoch: 5,
    name: "report.log",
    data: bytes("report"),
  });
  expect(sent).toEqual([]);
  expect(posted.at(-1)).toEqual({
    t: "fileUploaded",
    mountId: 7,
    pasteId: 20,
    status: { result: "unsupported" },
  });
});

test("a held file upload and its final paste never move to a new lease", () => {
  const { mount, control, sent, posted } = setup({ revision: 4 });
  control("self", 5);
  mount.uploadFile({
    t: "fileUpload",
    mountId: 7,
    pasteId: 20,
    epoch: 5,
    name: "report.log",
    data: bytes("report"),
  });
  mount.fileUploaded({ pasteId: 20, result: "progress", received: 6 });
  control("other", 6);
  control("self", 7);
  mount.fileUploaded({ pasteId: 20, result: "done", path: "/files/report.log" });
  mount.guardedInput(21, bytes("/files/report.log "), 5);

  expect(sent).toEqual([
    {
      kind: "file_upload",
      mountId: 7,
      pasteId: 20,
      epoch: 5,
      name: "report.log",
      total: 6,
      offset: 0,
      data: bytes("report"),
    },
    { kind: "paste_cancel", mountId: 7, pasteId: 20 },
  ]);
  expect(
    posted.filter((message) => message.t === "fileUploaded" || message.t === "guardedInput"),
  ).toEqual([
    { t: "fileUploaded", mountId: 7, pasteId: 20, status: { result: "progress", received: 6 } },
    { t: "fileUploaded", mountId: 7, pasteId: 20, status: { result: "rejected" } },
    { t: "guardedInput", mountId: 7, guardedId: 21, result: "aborted" },
  ]);
});

test.each([true, false])("uses latest mount visibility %s when reconnect transmits", (visible) => {
  const { mount, sent } = setup({ revision: 5 });
  mount.size(80, 24);
  mount.resumeStarted({ id: "old", offset: 0, snapshot: true });
  mount.setVisible(!visible);
  expect(mount.disconnect()).toBe(true);
  mount.open();
  const queued = sent.at(-1);
  if (queued?.kind !== "mount") throw new Error("Missing queued mount");
  expect(queued.visible).toBe(!visible);

  mount.setVisible(visible);
  expect(mount.prepareMount(queued)).toMatchObject({ visible });
});

test.each([true, false])(
  "synchronizes replacement visibility %s before another take",
  (visible) => {
    const { mount, sent, control, inputs, posted } = setup({ revision: 5 });
    mount.size(80, 24);
    mount.resumeStarted({ id: "old", offset: 0, snapshot: true });
    mount.setVisible(!visible);
    expect(mount.disconnect()).toBe(true);
    mount.open();
    const queued = sent.at(-1);
    if (queued?.kind !== "mount") throw new Error("Missing queued mount");
    expect(mount.prepareMount(queued)).toMatchObject({ visible: !visible });

    mount.setVisible(visible);
    expect(sent.at(-1)).toBe(queued);
    mount.resumeStarted({ id: "new", offset: 0, snapshot: true });
    control("none", 1);
    expect(sent.at(-1)).toEqual({ kind: "visibility", mountId: 7, visible });

    if (visible) {
      mount.take(1, { cols: 80, rows: 24 });
      mount.input(bytes("R"));
      mount.input(bytes("3"));
    }
    expect(inputs()).toEqual([]);
    if (visible) control("self", 2, { takeId: 1, take: "taken" });
    expect(inputs()).toEqual(visible ? ["2:R", "2:3"] : []);
    expect(posted).not.toContainEqual(expect.objectContaining({ t: "unsent" }));
  },
);

test("reconnect writes disconnected keys in order only after guarded control is confirmed", () => {
  const { mount, sent, control, inputs } = setup({ revision: 5 });
  mount.size(80, 24);
  mount.resumeStarted({ id: "stream", offset: 0, snapshot: true });
  mount.advance(42);
  expect(mount.disconnect()).toBe(true);
  mount.input(bytes("one"));
  mount.input(bytes("two"));
  expect(inputs()).toEqual([]);
  const opened = mount.prepareMount({
    kind: "mount",
    mountId: 7,
    reference: REFERENCE,
    visible: true,
  });
  expect(opened).toMatchObject({ resume: { cursor: { id: "stream", offset: 42 } } });
  expect(mount.resumeStarted({ id: "stream", offset: 42, snapshot: false })).toBe(false);
  control("none", 1);
  const take = sent.at(-1);
  expect(take).toMatchObject({ kind: "take", resume: true, cols: 80, rows: 24 });
  if (take?.kind !== "take") throw new Error("Missing guarded take");
  // Control projections can reach the client before the correlated take receipt.
  control("none", 2);
  mount.input(bytes("three"));
  control("self", 2);
  expect(inputs()).toEqual([]);
  control("self", 2, { takeId: take.takeId, take: "taken" });
  expect(inputs()).toEqual(["2:onetwothree"]);
});

test("a missing resume take receipt drops queued input and allows a fresh take", () => {
  vi.useFakeTimers();
  const { mount, sent, posted, control, inputs } = setup({ revision: 5 });
  mount.size(80, 24);
  mount.resumeStarted({ id: "stream", offset: 0, snapshot: true });
  expect(mount.disconnect()).toBe(true);
  mount.input(bytes("old\r"));
  mount.resumeStarted({ id: "stream", offset: 0, snapshot: false });
  control("none", 1);
  const resumeTake = sent.at(-1);
  if (resumeTake?.kind !== "take" || !resumeTake.resume) throw new Error("Missing guarded take");

  mount.take(1, { cols: 80, rows: 24 });
  expect(posted).toContainEqual({ t: "takeAborted", mountId: 7, takeId: 1 });
  vi.advanceTimersByTime(TAKE_RECEIPT_TIMEOUT_MS);
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 4 });

  mount.take(2, { cols: 80, rows: 24 });
  expect(sent.at(-1)).toMatchObject({ kind: "take", takeId: 2 });
  mount.input(bytes("new"));
  control("self", 2, { takeId: resumeTake.takeId, take: "taken" });
  expect(inputs()).toEqual([]);
  control("self", 3, { takeId: 2, take: "taken" });
  vi.advanceTimersByTime(10_000);
  expect(inputs()).toEqual(["3:new"]);
  expect(posted).not.toContainEqual({ t: "reconnectInput", mountId: 7, reason: "expired" });
});

test.each([
  ["capacity", new Uint8Array(16 * 1024 + 1), 0],
  ["expired", bytes("key"), 10_000],
] as const)(
  "reports reconnect input %s and discards the entire unsent batch",
  (reason, data, wait) => {
    vi.useFakeTimers();
    const { mount, control, inputs, posted } = setup({ revision: 5 });
    mount.size(80, 24);
    mount.resumeStarted({ id: "stream", offset: 0, snapshot: true });
    expect(mount.disconnect()).toBe(true);
    mount.input(data);
    vi.advanceTimersByTime(wait);
    mount.input(bytes("following"));
    mount.resumeStarted({ id: "stream", offset: 0, snapshot: false });
    control("none", 1);
    expect(inputs()).toEqual([]);
    expect(posted).toContainEqual({ t: "reconnectInput", mountId: 7, reason });
    vi.useRealTimers();
  },
);

test("snapshot fallback clears the client screen, sends guarded take, and flushes or rejects queued keys by server verdict", () => {
  // Full daemon restart onto exact original PTY: snapshot fallback resets screen and flushes queued unsent keys after guarded take succeeds.
  const recovered = setup({ revision: 5 });
  recovered.mount.size(80, 24);
  recovered.mount.resumeStarted({ id: "old", offset: 0, snapshot: true });
  expect(recovered.mount.disconnect()).toBe(true);
  recovered.mount.input(bytes("after-restart"));
  expect(recovered.mount.resumeStarted({ id: "new", offset: 0, snapshot: true })).toBe(true);
  recovered.control("none", 1);
  const resumeTake = recovered.sent.at(-1);
  expect(resumeTake).toMatchObject({ kind: "take", resume: true, cols: 80, rows: 24 });
  if (resumeTake?.kind !== "take") throw new Error("Missing guarded resume take");
  recovered.control("self", 2, { takeId: resumeTake.takeId, take: "taken" });
  expect(recovered.inputs()).toEqual(["2:after-restart"]);

  // Replaced PTY or expired replay window: server refuses guarded take with conflict, client drops queued keys.
  const refused = setup({ revision: 5 });
  refused.mount.size(80, 24);
  refused.mount.resumeStarted({ id: "old", offset: 0, snapshot: true });
  expect(refused.mount.disconnect()).toBe(true);
  refused.mount.input(bytes("old terminal"));
  expect(refused.mount.resumeStarted({ id: "new", offset: 0, snapshot: true })).toBe(true);
  refused.control("none", 1);
  const conflictTake = refused.sent.at(-1);
  if (conflictTake?.kind !== "take") throw new Error("Missing guarded conflict take");
  refused.control("none", 1, { takeId: conflictTake.takeId, take: "conflict" });
  expect(refused.inputs()).toEqual([]);
  expect(refused.posted).toContainEqual({ t: "reconnectInput", mountId: 7, reason: "changed" });
});

test("disconnect reports a missing receipt and refuses to replay an incomplete command", () => {
  const { mount, control, inputs, posted } = setup({ revision: 5 });
  mount.size(80, 24);
  mount.resumeStarted({ id: "stream", offset: 0, snapshot: true });
  control("self", 1);
  mount.input(bytes("prefix"));
  expect(mount.disconnect()).toBe(true);
  mount.input(bytes("suffix"));
  mount.resumeStarted({ id: "stream", offset: 0, snapshot: false });
  control("none", 1);
  expect(inputs()).toEqual(["1:prefix"]);
  expect(posted).toContainEqual({ t: "unknown", mountId: 7, bytes: 6 });
  expect(posted).toContainEqual({ t: "unsent", mountId: 7, bytes: 6 });
});
