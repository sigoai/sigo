#!/usr/bin/env node
// Probe for ADR-0012 Chat bridge: does `agy acp` restore history through
// session/load, what happens when two processes (or the TUI) open one session,
// and how does it stream chunks, tool calls, permission requests, and cancels?
//
// Usage: AGY_BIN=agy PROBE_CWD=<fresh empty dir> node agy-acp-probe.mjs [step] [sessionId]
//   steps: all (default) | new | restore <id> | resume <id> | concurrent <id> | tui <id>
//          | tuiprompt [id] | caps | chunks [id] | tools [id] | cancel [id]
//   Prompt turns: all 4 (new 1, restore 1, concurrent 2), tuiprompt 2 (+1 without id),
//   chunks 1, tools 2, cancel 1; tui and caps none. tui and tuiprompt need python3.
//   With an id, chunks/tools/cancel load that session instead of creating one; prompts are
//   spaced 20 s apart and the run stops if agy answers "Verification Required".
//   tuiprompt accepts agy's folder trust dialog, which writes agy settings: back them up first.
// Prints a JSON trace (one event per line): requests, results, errors, and
// session/update kinds with the user/agent text they carried.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const BIN = process.env.AGY_BIN ?? "agy";
const CWD = process.env.PROBE_CWD ?? process.cwd();
const [step = "all", argId] = process.argv.slice(2);
const trace = [];
const log = (e) => trace.push(e);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set();

// Count update kinds and join message text, so a replay is visible at a glance.
function summarize(updates) {
  const counts = {};
  const text = { user: "", agent: "" };
  for (const u of updates) {
    const kind = u.update?.sessionUpdate ?? "?";
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === "user_message_chunk") text.user += (u.update.content?.text ?? "") + "|";
    if (kind === "agent_message_chunk") text.agent += u.update.content?.text ?? "";
  }
  return updates.length ? { n: updates.length, counts, ...text } : { n: 0 };
}

// Keep top-level scalars; show nested objects as key lists and arrays as lengths.
const brief = (r) =>
  r && typeof r === "object"
    ? Object.fromEntries(
        Object.entries(r).map(([k, v]) => [
          k,
          Array.isArray(v) ? `[${v.length}]` : v && typeof v === "object" ? Object.keys(v) : v,
        ]),
      )
    : r;

// Deep copy with long strings cut, for logging raw protocol objects.
const clip = (v) =>
  JSON.parse(
    JSON.stringify(v, (_, x) =>
      typeof x === "string" && x.length > 200 ? x.slice(0, 200) + "..." : x,
    ),
  );

// Permission answer that selects the first option of a kind family ("allow" or "reject"), preferring *_once.
const pick = (family) => (params) => {
  const options = params?.options ?? [];
  const o =
    options.find((x) => x.kind === `${family}_once`) ??
    options.find((x) => x.kind?.startsWith(family));
  return o ? { outcome: "selected", optionId: o.optionId } : { outcome: "cancelled" };
};

// onPermission(params) returns the ACP outcome; the default cancels every permission request.
function startAgent(name, { onPermission = () => ({ outcome: "cancelled" }) } = {}) {
  const child = spawn(BIN, ["acp"], { cwd: CWD, stdio: ["pipe", "pipe", "pipe"] });
  children.add(child);
  const pending = new Map();
  const updates = [];
  let nextId = 1;
  let cursor = 0;
  let stderr = "";
  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-400)));
  const exited = new Promise((r) =>
    child.on("exit", (code, signal) => {
      children.delete(child);
      log({ p: name, exit: code ?? signal, ...(code ? { stderrTail: stderr } : {}) });
      for (const { reject } of pending.values()) reject(new Error(`${name} exited`));
      r();
    }),
  );
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return log({ p: name, nonJson: line.slice(0, 120) });
    }
    if (msg.id !== undefined && !msg.method) return pending.get(msg.id)?.resolve(msg);
    if (msg.method && msg.id !== undefined) {
      // Agent-to-client request: permissions go to onPermission; anything else is refused.
      if (msg.method === "session/request_permission") {
        const outcome = onPermission(msg.params);
        log({
          p: name,
          agentRequest: msg.method,
          t: Date.now(),
          params: clip(msg.params),
          outcome,
        });
        return send({ jsonrpc: "2.0", id: msg.id, result: { outcome } });
      }
      log({ p: name, agentRequest: msg.method });
      return send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: "not supported by probe" },
      });
    }
    if (msg.method === "session/update") return updates.push({ ...msg.params, t: Date.now() });
    log({ p: name, notification: msg.method });
  });
  const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
  // Updates seen since the last take(), across all sessions of this process.
  const take = () => summarize(updates.slice(cursor, (cursor = updates.length)));
  async function request(method, params, timeoutMs = 180000) {
    const id = nextId++;
    take();
    send({ jsonrpc: "2.0", id, method, params });
    const msg = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${name} ${method} timed out`)), timeoutMs);
      pending.set(id, {
        resolve: (m) => (clearTimeout(t), pending.delete(id), resolve(m)),
        reject,
      });
    });
    log({
      p: name,
      req: method,
      ...(msg.error ? { error: msg.error } : { result: brief(msg.result) }),
      updates: take(),
    });
    return msg;
  }
  async function close() {
    child.stdin.end();
    const t = setTimeout(() => child.kill("SIGTERM"), 2000);
    await exited;
    clearTimeout(t);
  }
  return { request, notify, take, close, updates };
}

async function init(name, opts) {
  const a = startAgent(name, opts);
  const { result } = await a.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "acp-probe", version: "0" },
  });
  log({
    p: name,
    protocolVersion: result?.protocolVersion,
    agentInfo: result?.agentInfo,
    loadSession: result?.agentCapabilities?.loadSession,
    sessionCapabilities: Object.keys(result?.agentCapabilities?.sessionCapabilities ?? {}),
  });
  a.initResult = result;
  return a;
}
const open = (a, method, id) => a.request(method, { sessionId: id, cwd: CWD, mcpServers: [] });
const ofKind = (ups, kind) => ups.filter((u) => u.update?.sessionUpdate === kind);
const chunkText = (ups) => ups.map((u) => u.update.content?.text ?? "").join("");

// Go gently on the account: every prompt (ACP or TUI) starts at least GAP_MS after the
// previous one ended, counting the first from process start.
const GAP_MS = 20000;
let lastPromptEnd = Date.now();
const pace = () => sleep(Math.max(0, lastPromptEnd + GAP_MS - Date.now()));

async function prompt(a, id, text) {
  await pace();
  const from = a.updates.length;
  const msg = await a.request("session/prompt", {
    sessionId: id,
    prompt: [{ type: "text", text }],
  });
  lastPromptEnd = Date.now();
  // agy answers a flagged account with this text (HTTP 403 VALIDATION_REQUIRED in its log): never retry.
  if (
    chunkText(ofKind(a.updates.slice(from), "agent_message_chunk")).includes(
      "Verification Required",
    )
  )
    throw new Error("agy answered Verification Required; stopping");
  return msg;
}

async function stepNew() {
  const a = await init("P0");
  const id = (await a.request("session/new", { cwd: CWD, mcpServers: [] })).result.sessionId;
  log({ sessionId: id });
  await prompt(a, id, "Remember the word PELICAN. Reply only OK.");
  await a.close();
  return id;
}

// Log only counts and our own entry: the list may include the user's other conversations.
async function listOurs(a, name, id) {
  const sessions = (await a.request("session/list", { cwd: CWD })).result?.sessions ?? [];
  const sameCwd = sessions.filter((s) => s.cwd === CWD).length;
  log({
    p: name,
    listed: sessions.length,
    sameCwd,
    ours: sessions.find((s) => s.sessionId === id) ?? null,
  });
}

async function stepRestore(id) {
  const a = await init("PR");
  await listOurs(a, "PR", id);
  await open(a, "session/load", id);
  await sleep(2000);
  log({ p: "PR", lateUpdatesAfterLoad: a.take() });
  await prompt(a, id, "What word did I ask you to remember? Reply with the word only.");
  await a.close();
}

async function stepResume(id) {
  const a = await init("PS");
  await listOurs(a, "PS", id);
  await open(a, "session/resume", id);
  await sleep(2000);
  log({ p: "PS", lateUpdatesAfterResume: a.take() });
  await a.close();
}

// A fresh process loads the session and exits: its replay shows what is on disk now.
async function snapshot(name, id) {
  const a = await init(name);
  await open(a, "session/load", id);
  await a.close();
}

async function stepConcurrent(id) {
  const p1 = await init("P1");
  await open(p1, "session/load", id);
  const p2 = await init("P2");
  await open(p2, "session/load", id);
  await sleep(2000);
  log({ p: "P1", lateAfterLoads: p1.take() });
  log({ p: "P2", lateAfterLoads: p2.take() });
  await prompt(p1, id, "Also remember the word OTTER. Reply only OK.");
  await sleep(3000);
  log({ p: "P2", seenDuringP1Prompt: p2.take() });
  await snapshot("S1-afterP1Prompt", id);
  // P2's answer shows whether it sees P1's turn (shared state) or only its loaded copy.
  await prompt(p2, id, "List every word I asked you to remember, comma separated, nothing else.");
  await sleep(3000);
  log({ p: "P1", seenDuringP2Prompt: p1.take() });
  await snapshot("S2-afterP2Prompt", id);
  await p1.close();
  await p2.close();
  await snapshot("S3-afterBothClosed", id);
}

// Run argv under a PTY (120x40), relaying our stdin to it, until our stdin closes.
// `script` needs a TTY on its own stdin, so allocate the PTY with python3's pty module instead.
const PTY_RUN = `
import fcntl, os, pty, select, struct, sys, termios, time
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
inp = sys.stdin.fileno()
while True:
    ready = select.select([fd, inp], [], [], 0.5)[0]
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        sys.stdout.buffer.write(data); sys.stdout.flush()
    if inp in ready:
        data = os.read(inp, 4096)
        if not data:
            break
        os.write(fd, data)
try:
    os.kill(pid, 15)
    time.sleep(1)
    os.kill(pid, 9) if os.waitpid(pid, os.WNOHANG)[0] == 0 else None
except OSError:
    pass
`;
// Strip ANSI/OSC escapes and stray control bytes so the TUI screen reads as text.
const plainText = (s) =>
  s.replace(
    // oxlint-disable-next-line no-control-regex -- matching terminal escape bytes is the purpose
    /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|[\x00-\x08\x0e-\x1f]/g,
    "",
  );

function startTui(id) {
  const tui = spawn("python3", ["-c", PTY_RUN, BIN, "--conversation", id], {
    cwd: CWD,
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(tui);
  let out = "";
  tui.stdout.on("data", (d) => (out += d));
  tui.stderr.on("data", (d) => (out += d));
  const exited = new Promise((r) => tui.on("exit", () => (children.delete(tui), r())));
  return {
    out: () => out,
    type: (s) => tui.stdin.write(s),
    // True once the screen text written after byte offset `from` matches `re`; false after `ms`.
    async waitFor(re, ms, from = 0) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(250))
        if (re.test(plainText(out.slice(from)))) return true;
      return false;
    },
    async close() {
      tui.stdin.end();
      const t = setTimeout(() => tui.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(t);
    },
  };
}

function logScreen(label, raw) {
  // The TUI can show sign-in or verification URLs whose wrapped pieces carry tokens: redact them.
  const plain = plainText(raw).replace(/\S*(https?:|[?&=%])\S*|[\w-]{24,}/g, "<redacted>");
  log({
    p: label,
    bytes: raw.length,
    flagged: plain
      .split(/\r?\n/)
      .filter((l) =>
        /lock|another|in use|already|busy|warn|error|conflict|eligible|verify/i.test(l),
      )
      .slice(0, 10),
    tail: plain.replace(/\s+/g, " ").slice(-600),
  });
}

// Open the interactive TUI on the same conversation while P1 holds it; send no input.
// In an untrusted cwd it stops at the folder-trust dialog; answering it would write agy config, so we do not.
async function stepTui(id) {
  const p1 = await init("P1");
  await open(p1, "session/load", id);
  const tui = startTui(id);
  await sleep(12000);
  logScreen("TUI", tui.out());
  await tui.close();
  await p1.close();
}

// Like tui, but accepts the folder trust dialog, then the TUI and P1 (which holds the
// conversation over ACP) each send one turn; fresh processes reload it after each step.
async function stepTuiPrompt(id) {
  id ??= await stepNew();
  const p1 = await init("P1");
  await open(p1, "session/load", id);
  const tui = startTui(id);
  const trust = await tui.waitFor(/trust the contents/i, 20000);
  log({ p: "TUI", trustDialog: trust });
  if (trust) {
    logScreen("TUI-trustDialog", tui.out());
    // Enter takes the dialog's default (highlighted) choice.
    tui.type("\r");
  }
  const opened = tui.out().length;
  await sleep(6000);
  logScreen("TUI-opened", tui.out());
  // Never drive a sign-in screen (typing could start a login) or a flagged account.
  const gate = /log in with|sign in with|api key|not eligible|verify your account/i;
  if (gate.test(plainText(tui.out().slice(opened)))) {
    await tui.close();
    await p1.close();
    throw new Error("TUI shows a sign-in or account verification screen; stopped before typing");
  }
  await pace();
  const mark = tui.out().length;
  // The expected reply (NOREH) never appears in the typed prompt, so its echo cannot match.
  tui.type("Also remember the word HERON. Reply only with HERON spelled backwards.");
  await sleep(800);
  tui.type("\r");
  log({ p: "TUI", replied: await tui.waitFor(/NOREH/, 90000, mark) });
  lastPromptEnd = Date.now();
  await sleep(4000);
  logScreen("TUI-afterPrompt", tui.out().slice(mark));
  log({ p: "P1", seenDuringTuiPrompt: p1.take() });
  await snapshot("S1-afterTuiPrompt", id);
  await prompt(p1, id, "Also remember the word OTTER. Reply only OK.");
  await sleep(3000);
  logScreen("TUI-afterP1Prompt", tui.out().slice(mark));
  await snapshot("S2-afterP1Prompt", id);
  await tui.close();
  await snapshot("S3-afterTuiClosed", id);
  await p1.close();
  await snapshot("S4-afterBothClosed", id);
}

// Load the given session (to avoid creating new ones) or create one; returns { id, mode }.
async function useSession(a, id) {
  const { result } = id
    ? await open(a, "session/load", id)
    : await a.request("session/new", { cwd: CWD, mcpServers: [] });
  return { id: id ?? result.sessionId, mode: result?.modes?.currentModeId };
}

// initialize's auth methods (ids, names, descriptions only) and what session/new offers (modes, config).
async function stepCaps() {
  const a = await init("PK");
  log({
    p: "PK",
    authMethods: (a.initResult?.authMethods ?? []).map(({ id, name, description }) => ({
      id,
      name,
      description,
    })),
    agentCapabilities: clip(a.initResult?.agentCapabilities),
  });
  const { result } = await a.request("session/new", { cwd: CWD, mcpServers: [] });
  log({ p: "PK", sessionNew: clip(result) });
  // Mode switch without a prompt: "plan" is no more permissive than "default".
  await a.request("session/set_mode", { sessionId: result.sessionId, modeId: "plan" });
  await sleep(1000);
  log({ p: "PK", lateAfterSetMode: a.take() });
  await a.close();
}

// How a ~300-word reply is split into agent_message_chunk updates, with arrival offsets.
async function stepChunks(sessionId) {
  const a = await init("PC");
  const { id } = await useSession(a, sessionId);
  const from = a.updates.length;
  await pace(); // so t0 is when the prompt is sent
  const t0 = Date.now();
  const res = await prompt(
    a,
    id,
    "Write about 300 words of plain prose about rivers. No headings, lists, or markdown.",
  );
  const responseMs = Date.now() - t0;
  const ups = a.updates.slice(from);
  const chunks = ofKind(ups, "agent_message_chunk");
  log({
    p: "PC",
    stopReason: res.result?.stopReason,
    responseMs,
    chunks: chunks.length,
    sizes: chunks.map((u) => u.update.content?.text?.length ?? 0),
    offsetsMs: chunks.map((u) => u.t - t0),
    words: chunkText(chunks).split(/\s+/).filter(Boolean).length,
    thoughts: ofKind(ups, "agent_thought_chunk").map((u) => [
      u.update.content?.text?.length ?? 0,
      u.t - t0,
    ]),
    plans: ofKind(ups, "plan").map((u) => clip(u.update)),
  });
  await a.close();
}

// A file-writing prompt, twice in one session: tool_call updates and permission requests,
// rejected the first time, allowed the second.
async function stepTools(sessionId) {
  const file = join(CWD, "hello.txt");
  const readBack = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
  let family = "reject";
  const a = await init("PT", { onPermission: (params) => pick(family)(params) });
  const { id, mode } = await useSession(a, sessionId);
  log({ p: "PT", mode });
  for (const f of ["reject", "allow"]) {
    family = f;
    const before = readBack();
    const from = a.updates.length;
    const res = await prompt(a, id, "Create a file named hello.txt containing the word hi.");
    await sleep(1000);
    log({
      p: "PT",
      answer: f,
      stopReason: res.result?.stopReason,
      toolUpdates: a.updates
        .slice(from)
        .filter((u) => u.update?.sessionUpdate?.startsWith("tool_call"))
        .map((u) => clip(u.update)),
      fileBefore: before,
      fileAfter: readBack(),
    });
  }
  await a.close();
}

// Cancel a long reply 2 s after its first chunk: stopReason, and whether chunks keep coming.
async function stepCancel(sessionId) {
  const a = await init("PX");
  const { id } = await useSession(a, sessionId);
  const from = a.updates.length;
  await pace(); // so t0 is when the prompt is sent
  const t0 = Date.now();
  const done = prompt(a, id, "Count from 1 to 400, one number per line. No other text.");
  const started = () => ofKind(a.updates.slice(from), "agent_message_chunk").length > 0;
  for (const end = Date.now() + 60000; !started() && Date.now() < end;) await sleep(100);
  await sleep(2000);
  const tCancel = Date.now();
  a.notify("session/cancel", { sessionId: id });
  const res = await done;
  const tDone = Date.now();
  await sleep(3000);
  const chunks = ofKind(a.updates.slice(from), "agent_message_chunk");
  const after = chunks.filter((u) => u.t > tCancel);
  log({
    p: "PX",
    stopReason: res.result?.stopReason,
    error: res.error,
    cancelAtMs: tCancel - t0,
    responseMsAfterCancel: tDone - tCancel,
    chunksBeforeCancel: chunks.length - after.length,
    chunksAfterCancel: after.length,
    lastChunkMsAfterCancel: after.length ? after.at(-1).t - tCancel : null,
    chunksAfterResponse: chunks.filter((u) => u.t > tDone).length,
    lastLine: chunkText(chunks).trim().split("\n").at(-1),
  });
  await a.close();
}

process.on("exit", () => children.forEach((c) => c.kill("SIGKILL")));
try {
  const steps = {
    new: stepNew,
    restore: stepRestore,
    resume: stepResume,
    concurrent: stepConcurrent,
    tui: stepTui,
    tuiprompt: stepTuiPrompt,
    caps: stepCaps,
    chunks: stepChunks,
    tools: stepTools,
    cancel: stepCancel,
  };
  if (step === "all") {
    const id = await stepNew();
    await stepRestore(id);
    await stepResume(id);
    await stepConcurrent(id);
  } else if (steps[step]) await steps[step](argId);
  else throw new Error(`unknown step ${step}`);
} catch (e) {
  log({ fatal: String(e?.message ?? e) });
  process.exitCode = 1;
} finally {
  console.log("[\n" + trace.map((e) => JSON.stringify(e)).join(",\n") + "\n]");
  process.exit();
}
