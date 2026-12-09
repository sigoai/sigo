#!/usr/bin/env node
import assert from "node:assert/strict";
// Prototype for ADR 0012: give Codex a pre-trusted SessionStart hook purely via `-c`.
// Mirrors codex-rs at rust-v0.174.0; recheck on every Codex upgrade.
//
//   node codex-hook-trust.mjs args '<hook command>'  -> JSON array of argv: ["-c", "...", "-c", "..."]
//   node codex-hook-trust.mjs report <outfile>       -> hook mode: append one JSON line per SessionStart,
//                                                       incl. whether transcript_path exists yet
//   node codex-hook-trust.mjs selftest               -> check the hash against Codex's own test fixture
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, statSync } from "node:fs";

// hooks/src/engine/discovery.rs: `-c` is the SessionFlags layer, whose synthetic path is
// "/<session-flags>/config.toml"; hooks/src/lib.rs hook_key appends ":<event>:<group>:<handler>".
const STATE_KEY = "/<session-flags>/config.toml:session_start:0:0";
const TIMEOUT_SEC = 10;

// config/src/fingerprint.rs version_for_toml: sha256 over compact JSON with every object's keys sorted.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, sortKeys(v[k])]),
    );
  return v;
}
const versionFor = (value) =>
  "sha256:" +
  createHash("sha256")
    .update(JSON.stringify(sortKeys(value)))
    .digest("hex");

// discovery.rs hook_hash: the normalized identity of one handler. None fields are dropped by the
// TOML serializer; `async` is a plain bool so it is always present; timeout is normalized to a number.
const hookHash = (command) =>
  versionFor({
    event_name: "session_start",
    hooks: [{ type: "command", command, timeout: TIMEOUT_SEC, async: false }],
  });

// JSON string escapes are valid TOML basic-string escapes, except TOML also forbids a raw DEL.
const tomlString = (s) => JSON.stringify(s).replace(/\x7f/g, "\\u007f");

// The state key contains "." and Codex splits `-c` keys on ".", so the state goes in as an inline table.
function codexArgs(command) {
  if (!command.trim()) throw new Error("empty hook command");
  return [
    "-c",
    `hooks.SessionStart=[{hooks=[{type="command",command=${tomlString(command)},timeout=${TIMEOUT_SEC}}]}]`,
    "-c",
    `hooks.state={${tomlString(STATE_KEY)}={trusted_hash=${tomlString(hookHash(command))}}}`,
  ];
}

const [mode, arg] = process.argv.slice(2);
if (mode === "args" && arg) {
  console.log(JSON.stringify(codexArgs(arg)));
} else if (mode === "report" && arg) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const { hook_event_name, source, session_id, transcript_path } = input;
  // Whether the rollout file already exists when the hook runs, and its size at that moment.
  const size = transcript_path
    ? (statSync(transcript_path, { throwIfNoEntry: false })?.size ?? null)
    : null;
  appendFileSync(
    arg,
    JSON.stringify({
      at: new Date().toISOString(),
      ppid: process.ppid,
      hook_event_name,
      source,
      session_id,
      transcript_path,
      transcript_exists: size !== null,
      transcript_size: size,
    }) + "\n",
  );
} else if (mode === "selftest") {
  // Fixture from config/src/fingerprint_tests.rs.
  const fixture = {
    rows: [
      { z: 2, a: 1 },
      { z: 4, a: 3 },
    ],
    nested: { z: "text", a: true },
  };
  assert.equal(
    versionFor(fixture),
    "sha256:a5e4c8fbdbc75d185b0f2b5291bfb2de10e8c523d6c89248876fd78a97c83176",
  );
  assert.equal(tomlString('a"b\\c\x7f'), '"a\\"b\\\\c\\u007f"');
  console.log("ok");
} else {
  console.error("usage: codex-hook-trust.mjs args <command> | report <outfile> | selftest");
  process.exit(2);
}
