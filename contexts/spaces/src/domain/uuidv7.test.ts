import { describe, expect, it } from "vitest";

import { uuidv7 } from "./uuidv7.ts";

describe("uuidv7", () => {
  it("encodes the millisecond timestamp, version 7, and the RFC 9562 variant", () => {
    // 0x017F22E279B0 = 1645557742000 ms (RFC 9562 appendix A.6 example timestamp).
    const id = uuidv7(1_645_557_742_000);
    expect(id).toMatch(/^017f22e2-79b0-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("sorts by creation time", () => {
    expect(uuidv7(1000) < uuidv7(2000)).toBe(true);
  });
});
