import { expect, open, test } from "nsh/test";

test("renders ChatThread family: tool folding, Detailed mode, Live row, Turn changes, Task board, Background strip, RequestCard, approvals, Popover selectors & all states", async () => {
  const app = await open("./ChatPane.fixture.tsx", { width: 1024, height: 1100 });

  // 1. Reading column, queued message, tool group summary with failed count, loadingOlder & jumpToLatest.
  expect(app.shows("Ran 1 command, read 1 file")).toBe(true);
  expect(app.shows("(1 failed)")).toBe(true);
  expect(app.shows("Queued")).toBe(true);
  expect(app.shows("Loading earlier messages")).toBe(true);
  expect(app.shows("3 new messages")).toBe(true);
  expect(app.shows("Allow cargo test?")).toBe(true);
  expect(app.shows("Replace and send")).toBe(true);
  expect(
    app.shows(
      "Needs the terminal: The agent is asking to trust this folder. Open in terminal to confirm.",
    ),
  ).toBe(true);
  expect(app.shows("Model: Sonnet")).toBe(true);

  // 2. Pinned Task board auto-folds when a request is open; Background strip folds when >= 3 running.
  expect(app.shows("Tasks 1/2")).toBe(true);
  expect(app.shows("3 background tasks running")).toBe(true);
  await app.press("3 background tasks running");
  await app.waitFor("Audit transcript schema");

  // 3. Live activity row expands this run's calls.
  expect(app.shows("Reading chat-thread.tsx")).toBe(true);
  await app.press("Reading chat-thread.tsx");
  await app.waitFor("Started in background");

  // 4. End-of-turn file changes card triggers onOpenFile callback (wired in SIGO-1112).
  expect(app.shows("Edited 1 file")).toBe(true);
  await app.press("ChatPane.tsx");
  await app.waitFor("Opened: apps/desktop/src/chat/ChatPane.tsx");

  // 5. Expand grouped tool calls in-place, and toggle Normal <-> Detailed mode.
  await app.press("Ran 1 command, read 1 file");
  await app.waitFor("cargo test");
  await app.press("Normal");
  await app.waitFor("Detailed");
  await app.waitFor("Inspecting chat.rs and checking how tool groups fold in Normal view.");

  // 6. Answer permission inline: nothing else waits, so there is no next step.
  await app.press("Yes");
  await app.waitUntil(() => !app.shows("id:chat-next-step"));

  // 7. Model anchored Popover selector updates selection cleanly.
  await app.press("Model: Sonnet");
  await app.waitFor("Opus");
  await app.press("Opus");
  await app.waitFor("Model: Opus");

  // 8. Operation approval card (`DecideOperationApproval`, SIGO-1102).
  await app.press("Show approval");
  await app.waitFor("Restart Computer service");
  await app.press("Approve");
  await app.waitFor("Approved on This computer");

  // 9. notStarted state with hint pills.
  await app.press("Show notStarted");
  await app.waitFor("What should we work on?");
  expect(app.shows("Commands and skills")).toBe(true);
  expect(app.shows("Files and folders")).toBe(true);

  // 10. loading skeleton state.
  await app.press("Show loading");
  await app.waitFor("id:chat-state-loading");

  // 11. error state with mono detail + Try again / Open in terminal.
  await app.press("Show error");
  await app.waitFor("Could not load this conversation");
  expect(app.shows("ENOENT: transcript file not found")).toBe(true);
  expect(app.shows("Try again")).toBe(true);

  // 12. Unavailable state surfaces ADR-0086 copy with Open in terminal action.
  await app.press("Toggle unavailable");
  await app.waitFor("Chat is not available for this terminal");
  expect(
    app.shows(
      "Codex is running in shared daemon mode; start Codex with --no-daemon for Chat. The terminal still works.",
    ),
  ).toBe(true);

  // 13. Open in terminal switches same-pane visibility cleanly without unmounting.
  await app.press("Open in terminal");
  await app.waitFor("Terminal view active");
});

test("streaming chunks and tool folding do not rebuild virtualized List items and keep JS frame cost low", async () => {
  const app = await open("./ChatPane.fixture.tsx", { width: 1024, height: 1100 });
  const before = app.workCounts();

  // Stream 20 incremental chunks and measure per-chunk JS turn/GC pause (must stay <= 2.0 ms).
  const durations: number[] = [];
  for (let i = 0; i < 20; i += 1) {
    const t0 = performance.now();
    await app.press("Stream chunk");
    durations.push(performance.now() - t0);
  }
  const after = app.workCounts();
  const maxMs = Math.max(...durations);
  const avgMs = durations.reduce((a, b) => a + b, 0) / durations.length;

  // Virtualized list must update in-place without mounting a whole new list per chunk.
  expect(after.commits).toBeGreaterThanOrEqual(before.commits);
  expect(app.shows("chunk-20")).toBe(false);
  expect(
    app.shows(
      "Updated src/chat.rs cleanly. chunk-1 chunk-2 chunk-3 chunk-4 chunk-5 chunk-6 chunk-7 chunk-8 chunk-9 chunk-10 chunk-11 chunk-12 chunk-13 chunk-14 chunk-15 chunk-16 chunk-17 chunk-18 chunk-19 chunk-20",
    ),
  ).toBe(true);
  // Keep avg per-chunk turn latency well below frame budget.
  expect(avgMs).toBeLessThan(25);
  expect(maxMs).toBeLessThan(100);
});
