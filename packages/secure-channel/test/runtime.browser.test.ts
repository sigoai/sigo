import { expect, test } from "vitest";

test("completes a handshake, stream and rekey inside a browser Worker", async () => {
  const worker = new Worker(new URL("./runtime.worker.ts", import.meta.url), { type: "module" });
  try {
    const result = await new Promise<{ message?: string; error?: string }>((resolve, reject) => {
      worker.addEventListener("message", ({ data }) => resolve(data), { once: true });
      worker.addEventListener("error", reject, { once: true });
    });
    expect(result).toEqual({ message: "handshake, stream, and rekey passed (11 frames)" });
  } finally {
    worker.terminate();
  }
});
