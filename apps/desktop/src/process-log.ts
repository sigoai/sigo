import type { CoreLogEntry } from "@sigo/environment/contract";

// Structured diagnostic log for the desktop main process (SIGO-255 Spec A2):
// Records Host daemon exit/restart/recovery (the terminal data channel goes through Host daemon per
// ADR-0028; there is no separate terminal Host process). Strict field allowlist; never logs
// credentials, terminal contents, or user input bytes.

const MAX_ENTRIES = 200;

export type HostDaemonDiagnosticEvent =
  | { readonly kind: "exited"; readonly exitCode: number; readonly attempt: number }
  | { readonly kind: "holder_exited" }
  | { readonly kind: "running"; readonly attempt: number; readonly recovered: boolean };

function normalizeExitCode(exitCode: number): string {
  if (!Number.isFinite(exitCode)) return "exited";
  const rounded = Math.trunc(exitCode);
  return rounded === 0 ? "exited" : `exit_${Math.abs(rounded)}`;
}

export class DesktopProcessLog {
  readonly #entries: CoreLogEntry[] = [];
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  // Keep the scope, detail, and exit code understood by existing connection log readers.
  recordHostDaemon(event: HostDaemonDiagnosticEvent): void {
    if (event.kind === "exited") {
      this.#push({
        at: this.#now(),
        kind: "reconnecting",
        detail: "companion",
        scope: "companion",
        stage: "close",
        code: event.exitCode === 0 ? "companion_exited" : normalizeExitCode(event.exitCode),
        outcome: "reconnecting",
        attempt: Math.max(0, Math.round(event.attempt)),
      });
      return;
    }
    if (event.kind === "holder_exited") {
      this.#push({
        at: this.#now(),
        kind: "reconnecting",
        detail: "companion",
        scope: "companion",
        stage: "close",
        code: "holder_exited",
        outcome: "reconnecting",
      });
      return;
    }
    if (event.recovered) {
      this.#push({
        at: this.#now(),
        kind: "connected",
        detail: "companion",
        scope: "companion",
        stage: "connect",
        code: "ok",
        outcome: "recovered",
        ...(event.attempt > 0 && { attempt: Math.round(event.attempt) }),
      });
    }
  }

  entries(): CoreLogEntry[] {
    return [...this.#entries];
  }

  #push(entry: CoreLogEntry): void {
    this.#entries.push(entry);
    if (this.#entries.length > MAX_ENTRIES) {
      this.#entries.splice(0, this.#entries.length - MAX_ENTRIES);
    }
  }
}
