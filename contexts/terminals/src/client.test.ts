import { decodeOpenHeader, METHOD_TERMINAL_RECORDS } from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, test } from "vitest";

import {
  checkTerminalImageSize,
  ImagePasteFailure,
  openProtoTerminalRecordsStream,
  terminalImageNotice,
  terminalImagePasteResult,
} from "./client.ts";
import { MAX_TERMINAL_IMAGE_BYTES } from "./image-paste-contract.ts";
import { TerminalStreamLost } from "./infrastructure/core-directory.ts";

describe("terminal image paste messages", () => {
  test("exposes English notices with no Chinese characters", () => {
    for (const message of Object.values(terminalImageNotice)) {
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/\p{Script=Han}/u);
    }
    expect(new TerminalStreamLost().message).toBe("Terminal observation stream interrupted");
  });

  test("rejects empty and oversized images with English ImagePasteFailure messages", () => {
    expect(() => checkTerminalImageSize(0)).toThrow(ImagePasteFailure);
    expect(() => checkTerminalImageSize(0)).toThrow(
      "Could not upload image. The clipboard image is empty.",
    );
    expect(() => checkTerminalImageSize(MAX_TERMINAL_IMAGE_BYTES + 1)).toThrow(
      "Could not upload image. Images must be 8 MiB or smaller.",
    );
  });

  test("tells the user what to do next for every way an upload can end", () => {
    expect(terminalImageNotice.lost).toBe(
      "The connection was lost before the image was uploaded. Paste the image again.",
    );
    expect(terminalImageNotice.controlLost).toBe(
      "The image was not uploaded because control moved elsewhere. Take control, then paste the image again.",
    );
    expect(terminalImageNotice.unsent).toBe(
      "The image was not added to the terminal. Paste it again.",
    );
    expect(() => terminalImagePasteResult("invalid")).toThrow(
      "Could not upload image. Use a PNG, JPEG, GIF or WebP image.",
    );
    expect(() => terminalImagePasteResult("failed")).toThrow(
      "Could not finish uploading the image. Paste it again.",
    );
  });

  test("maps paste results and throws English ImagePasteFailure for errors", () => {
    expect(terminalImagePasteResult("done")).toBe("written");
    expect(terminalImagePasteResult("rejected")).toBe("unsent");
    for (const result of ["unsupported", "invalid", "path_invalid", "failed"] as const) {
      expect(() => terminalImagePasteResult(result)).toThrow(ImagePasteFailure);
      expect(() => terminalImagePasteResult(result)).toThrow(/^[^\p{Script=Han}]+$/u);
    }
    expect(() => terminalImagePasteResult("path_invalid")).toThrow(
      "Image uploaded, but the path returned by the remote machine cannot be pasted.",
    );
  });
});

describe("openProtoTerminalRecordsStream", () => {
  test("opens a raw mux stream directly with METHOD_TERMINAL_RECORDS metadata", async () => {
    const [left, right] = createMemoryCarrierPair();
    const [client, server] = await Promise.all([
      openLocalSession(left, "initiator"),
      openLocalSession(right, "responder"),
    ]);
    try {
      const received = Promise.withResolvers<{ method: string; bytes: number[] }>();
      server.onStream((stream) => {
        void (async () => {
          const { method } = decodeOpenHeader(stream.options.metadata);
          for await (const chunk of stream.messages) {
            received.resolve({ method, bytes: Array.from(chunk) });
            break;
          }
        })();
      });
      const controller = new AbortController();
      const stream = openProtoTerminalRecordsStream(
        client,
        { priority: "interactive-terminal" },
        controller.signal,
      );
      await stream.send(new Uint8Array([1, 2, 3]));
      await expect(received.promise).resolves.toEqual({
        method: METHOD_TERMINAL_RECORDS,
        bytes: [1, 2, 3],
      });
      controller.abort();
      await stream.finished;
    } finally {
      client.close();
      server.close();
    }
  });
});
