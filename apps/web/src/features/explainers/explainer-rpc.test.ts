import {
  DaemonRpcError,
  DecidePublicationConsentRequest_Choice,
  FollowUpResponderKind,
  SourceChangeKind,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { describe, expect, test } from "vitest";

import {
  decidePublicationConsent,
  readPublicationConsent,
} from "./explainer-publication-consent-rpc.ts";
import {
  authorizeExplainerFollowUp,
  compareExplainerSources,
  probeExplainerFollowUpResponder,
  readExplainerSourceDiff,
} from "./source-comparison-rpc.ts";

const PENDING_ID = "00000000-0000-4000-8000-000000000001";
const CAPABILITY_ID = "00000000-0000-4000-8000-000000000002";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const DIGEST = "c".repeat(64);

const ORIGIN = {
  environmentId: "env-1",
  repository: {
    root: "/repo",
    identity: "git:example/repo",
    commit: COMMIT_A,
    sourceFiles: ["src/app.ts"],
  },
};

describe("explainer publication consent RPC", () => {
  test("reads pending publication consent directly over ExplainerPublicationService", async () => {
    const rpc = createFakeRpcClient(({ method }) => {
      expect(method).toBe("GetPublicationConsent");
      return {
        pending: {
          id: PENDING_ID,
          title: "Architecture walkthrough",
          terminalCoreId: "core-1",
          terminalId: "term-1",
          mac: true,
        },
      };
    });

    await expect(readPublicationConsent(rpc, new AbortController().signal)).resolves.toEqual({
      pending: {
        id: PENDING_ID,
        title: "Architecture walkthrough",
        terminalCoreId: "core-1",
        terminalId: "term-1",
        mac: true,
      },
    });
  });

  test.each([
    StatusCode.NOT_FOUND,
    StatusCode.UNIMPLEMENTED,
    StatusCode.PERMISSION_DENIED,
    StatusCode.UNAUTHENTICATED,
  ])("treats %s as no pending consent", async (status) => {
    const rpc = createFakeRpcClient(() => {
      throw new DaemonRpcError(status, "", "unavailable");
    });

    await expect(readPublicationConsent(rpc, new AbortController().signal)).resolves.toEqual({});
  });

  test("maps upload and keep-local decisions to proto enum values", async () => {
    const choices: DecidePublicationConsentRequest_Choice[] = [];
    const rpc = createFakeRpcClient(({ method, input }) => {
      expect(method).toBe("DecidePublicationConsent");
      const request = input as { id: string; choice: DecidePublicationConsentRequest_Choice };
      choices.push(request.choice);
      return {};
    });

    await decidePublicationConsent(rpc, PENDING_ID, "upload");
    await decidePublicationConsent(rpc, PENDING_ID, "keep-local");
    expect(choices).toEqual([
      DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
      DecidePublicationConsentRequest_Choice.KEEP_ON_COMPUTER,
    ]);
  });
});

describe("explainer source comparison and follow-up RPC", () => {
  test("compares sources and maps SourceChangeKind variants", async () => {
    const rpc = createFakeRpcClient(({ method, input }) => {
      expect(method).toBe("CompareSources");
      expect(input).toMatchObject({ origin: ORIGIN.repository });
      return {
        targetCommit: COMMIT_B,
        branch: "main",
        total: 1,
        changes: [
          {
            path: "src/app.ts",
            kind: SourceChangeKind.MODIFIED,
            added: 4,
            removed: 2,
          },
        ],
      };
    });

    await expect(
      compareExplainerSources(rpc, ORIGIN, new AbortController().signal),
    ).resolves.toEqual({
      targetCommit: COMMIT_B,
      branch: "main",
      total: 1,
      changes: [
        {
          path: "src/app.ts",
          newPath: null,
          kind: "modified",
          added: 4,
          removed: 2,
        },
      ],
    });
  });

  test("surfaces daemon domainCode when compareSources fails", async () => {
    const rpc = createFakeRpcClient(() => {
      throw new DaemonRpcError(StatusCode.NOT_FOUND, "root_not_found", "missing checkout");
    });

    await expect(
      compareExplainerSources(rpc, ORIGIN, new AbortController().signal),
    ).rejects.toThrow("root_not_found");
  });

  test("reads a source diff over SourceComparisonService", async () => {
    const rpc = createFakeRpcClient(({ method }) => {
      expect(method).toBe("ReadSourceDiff");
      return {
        meta: {
          path: "src/app.ts",
          status: 1,
          additions: 1,
          deletions: 0,
          isBinary: false,
          isTruncated: false,
        },
        hunks: [],
      };
    });

    const diff = await readExplainerSourceDiff(
      rpc,
      { origin: ORIGIN, targetCommit: COMMIT_B, path: "src/app.ts" },
      new AbortController().signal,
    );
    expect(diff.meta.path).toBe("src/app.ts");
    expect(diff.hunks).toEqual([]);
  });

  test("authorizes follow-up launch and maps domainCode failures", async () => {
    const rpc = createFakeRpcClient(({ method }) => {
      expect(method).toBe("AuthorizeFollowUp");
      return { capability: CAPABILITY_ID };
    });

    await expect(
      authorizeExplainerFollowUp(
        rpc,
        {
          accountId: "acc-1",
          intentDigest: DIGEST,
          repositoryIdentity: "git:example/repo",
          commit: COMMIT_A,
          agent: "codex",
        },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ capability: CAPABILITY_ID });

    const denied = createFakeRpcClient(() => {
      throw new DaemonRpcError(StatusCode.NOT_FOUND, "root_not_found", "no checkout");
    });
    await expect(
      authorizeExplainerFollowUp(
        denied,
        {
          accountId: "acc-1",
          intentDigest: DIGEST,
          repositoryIdentity: "git:example/repo",
          commit: COMMIT_A,
          agent: "codex",
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "root_not_found" });
  });

  test("probes follow-up responder and returns null on RPC error", async () => {
    const rpc = createFakeRpcClient(({ method, input }) => {
      expect(method).toBe("ProbeFollowUpResponder");
      expect(input).toMatchObject({
        coreId: "core-1",
        terminalId: "term-1",
        agent: "codex",
        conversationId: "conv-1",
      });
      return { responder: FollowUpResponderKind.ORIGINAL_CONVERSATION, busy: true };
    });

    await expect(
      probeExplainerFollowUpResponder(
        rpc,
        { coreId: "core-1", terminalAddress: "term-1", agent: "codex", conversationId: "conv-1" },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ responder: "original-conversation", busy: true });

    const unavailable = createFakeRpcClient(() => {
      throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "offline");
    });
    await expect(
      probeExplainerFollowUpResponder(
        unavailable,
        { coreId: "core-1", terminalAddress: "term-1", agent: "codex", conversationId: "conv-1" },
        new AbortController().signal,
      ),
    ).resolves.toBeNull();
  });
});
