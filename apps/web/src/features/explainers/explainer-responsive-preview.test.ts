import { staticExplainerDocument } from "@sigo/explainers/client";
import { expect, it } from "vitest";

it("keeps embedded picture candidates without reintroducing network and authored scripts", () => {
  const image = "data:image/png;base64,AA==";
  const source = staticExplainerDocument(
    `
    <picture>
      <source media="(min-width: 600px)" srcset="${image} 2x">
      <img src="${image}" srcset="${image} 1x, https://fixture.example/image.png 2x" alt="Example">
    </picture>
    <script src="data:text/javascript;base64,ZXZpbA=="></script>
  `,
    0,
  );
  const document = new DOMParser().parseFromString(source, "text/html");
  expect(document.querySelector("source")?.getAttribute("srcset")).toBe(`${image} 2x`);
  expect(document.querySelector("img")?.getAttribute("src")).toBe(image);
  expect(document.querySelector("img")?.hasAttribute("srcset")).toBe(false);
  expect(document.querySelector("script[src]")).toBeNull();
  expect(
    document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
  ).toContain("connect-src 'none'");
});
