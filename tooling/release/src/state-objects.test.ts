import { expect, it } from "vitest";

import { signS3 } from "./state-objects.ts";

// The key ID is not part of what gets signed, so any name gives the published signature.
// "GET Object" in "Authenticating Requests: Using the Authorization Header" of the Amazon S3 API reference.
it("signs the published AWS example", () => {
  const headers = signS3(
    {
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9" },
    },
    { id: "example-key-id", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    "us-east-1",
    new Date("2013-05-24T00:00:00.000Z"),
  );
  expect(headers["Authorization"]).toBe(
    "AWS4-HMAC-SHA256 Credential=example-key-id/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});
