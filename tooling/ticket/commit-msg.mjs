#!/usr/bin/env node
// Non-blocking commit-msg hook helper: reminds maintainers when a commit subject
// references a SIGO-<n> ticket that is still in backlog or todo.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { z } from "zod";

export const DEFAULT_TIMEOUT_MS = 2000;

const TICKET_ID = /\bSIGO-\d+\b/g;
const REMIND_STATUSES = new Set(["backlog", "todo"]);
const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "cli.mjs");
const ticketStatusSchema = z.object({ status: z.string() });

function readSubject(filePath) {
  if (!filePath) return "";
  try {
    const content = readFileSync(filePath, "utf8");
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    return firstLine.startsWith("#") ? "" : firstLine;
  } catch {
    // Missing or unreadable commit message file must never block a commit.
    return "";
  }
}

function extractTicketIds(subject) {
  return [...new Set(subject.match(TICKET_ID) ?? [])];
}

function showTicketViaCli(id, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI_PATH, "show", id],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        try {
          const parsed = ticketStatusSchema.safeParse(JSON.parse(stdout));
          resolve(parsed.success ? parsed.data : null);
        } catch {
          // Malformed CLI output is treated as unavailable so commits stay unblocked.
          resolve(null);
        }
      },
    );
  });
}

function withTimeout(promise, timeoutMs) {
  if (timeoutMs <= 0) return Promise.resolve({ timedOut: true, value: null });
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true, value: null }), timeoutMs);
    timer.unref?.();
  });
  const settled = Promise.resolve(promise).then(
    (value) => ({ timedOut: false, value }),
    () => ({ timedOut: false, value: null }),
  );
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}

function formatReminder(stale) {
  if (stale.length === 1) {
    const { id, status } = stale[0];
    return `Reminder: ${id} is still ${status} (run "pnpm ticket start ${id}" to mark it in_progress).\n`;
  }
  const summary = stale.map(({ id, status }) => `${id} (${status})`).join(", ");
  return `Reminder: ${summary} are still open (run "pnpm ticket start <ID>" to mark them in_progress).\n`;
}

/**
 * Inspects a git commit message file and prints a single non-blocking reminder if any
 * referenced SIGO-<n> ticket in the subject is still `backlog` or `todo`.
 * Always resolves to exit code 0.
 *
 * @param {string[]} argv
 * @param {{
 *   tracker?: { get: (id: string) => unknown },
 *   lookup?: (id: string, remainingMs: number) => unknown,
 *   timeoutMs?: number,
 *   err?: (text: string) => void,
 * }} [options]
 * @returns {Promise<number>}
 */
export async function main(
  argv,
  {
    tracker,
    lookup,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    err = (text) => process.stderr.write(text),
  } = {},
) {
  const subject = readSubject(argv[0]);
  const ids = extractTicketIds(subject);
  if (ids.length === 0) return 0;

  const query =
    lookup ??
    (tracker ? (id) => tracker.get(id) : (id, remainingMs) => showTicketViaCli(id, remainingMs));

  const deadline = Date.now() + timeoutMs;
  const stale = [];

  for (const id of ids) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;

    let result;
    try {
      result = await withTimeout(
        Promise.resolve().then(() => query(id, remainingMs)),
        remainingMs,
      );
    } catch {
      // Defensive guard: lookup failures must never block git commit.
      continue;
    }

    if (result.timedOut) break;
    const parsed = ticketStatusSchema.safeParse(result.value);
    if (parsed.success && REMIND_STATUSES.has(parsed.data.status)) {
      stale.push({ id, status: parsed.data.status });
    }
  }

  if (stale.length > 0) {
    err(formatReminder(stale));
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
