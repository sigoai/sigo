import { describe, expect, test } from "vitest";

import {
  checkTerminalImageSize,
  ImagePasteFailure,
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
