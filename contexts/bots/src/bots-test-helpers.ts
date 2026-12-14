import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type BrainBotConfig,
  type BrainEnginePort,
  type BrainStreamEvent,
  type BrainSubmissionHandle,
  type BrainSubmissionOutcome,
  type BrainSubmissionRequest,
} from "@sigo/bot-tooling";
import { afterEach, expect } from "vitest";

const tempDirs: string[] = [];

export function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-bots-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface StubSubmission {
  readonly request: BrainSubmissionRequest;
  readonly deferred: Deferred<BrainSubmissionOutcome>;
  aborted: boolean;
}

export interface StubBrainEngine {
  readonly engine: BrainEnginePort;
  readonly ensuredConfigs: Map<string, BrainBotConfig>;
  readonly deletedBotIds: string[];
  readonly submissions: StubSubmission[];
  emitStream(event: BrainStreamEvent): void;
}

export function createStubBrainEngine(
  abortOutcome: (request: BrainSubmissionRequest) => BrainSubmissionOutcome = () => ({
    status: "unanswered",
    reason: "aborted",
  }),
): StubBrainEngine {
  const ensuredConfigs = new Map<string, BrainBotConfig>();
  const deletedBotIds: string[] = [];
  const submissions: StubSubmission[] = [];
  const streamListeners = new Map<string, Set<(event: BrainStreamEvent) => void>>();

  const engine: BrainEnginePort = {
    async ensureBotSession(botId, config) {
      ensuredConfigs.set(botId, config);
      return { rebuiltFromSeed: false };
    },
    async configureBotSession(botId, config) {
      ensuredConfigs.set(botId, config);
    },
    async deleteBotSession(botId) {
      deletedBotIds.push(botId);
      ensuredConfigs.delete(botId);
      streamListeners.delete(botId);
    },
    async submitEvent(request): Promise<BrainSubmissionHandle> {
      const deferred = createDeferred<BrainSubmissionOutcome>();
      const entry = { request, deferred, aborted: false };
      submissions.push(entry);
      return {
        submissionId: `sub_${submissions.length}`,
        operationId: request.operationId,
        wait: () => deferred.promise,
        async abort() {
          entry.aborted = true;
          deferred.resolve(abortOutcome(request));
          return "aborted";
        },
      };
    },
    async subscribeBotStream(botId, listener) {
      let set = streamListeners.get(botId);
      if (!set) {
        set = new Set();
        streamListeners.set(botId, set);
      }
      set.add(listener);
      return async () => {
        set.delete(listener);
      };
    },
    async deliverSignal() {
      return "not_found";
    },
    async compact() {
      return undefined;
    },
    getWakeState() {
      return { active: false };
    },
    async inspectBot(botId) {
      return { botId, activeTasks: 0, parkedTools: [], compactionEpoch: 0 };
    },
    resume() {},
    async waitForIdle() {},
    async close() {},
  };

  return {
    engine,
    ensuredConfigs,
    deletedBotIds,
    submissions,
    emitStream(event: BrainStreamEvent) {
      for (const listener of streamListeners.get(event.botId) ?? []) {
        listener(event);
      }
    },
  };
}

export function verifyRecoveryIsolation(
  refusal: unknown,
  admitted: readonly string[],
  healthyBotId: string,
): void {
  expect(refusal).toMatchObject({ code: "bot_recovery_unavailable" });
  expect(admitted).toEqual([healthyBotId]);
}
