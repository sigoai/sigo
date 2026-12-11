import { initialTileTone } from "@sigo/design-tokens";
import { render } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { InitialTile } from "./initial-tile.tsx";

function tile() {
  return document.querySelector('[data-slot="initial-tile"]');
}

describe("InitialTile", () => {
  test("renders uppercase initial at 22px with tile radius and decorative semantics", () => {
    render(<InitialTile name="herdbeat" tone={2} />);
    expect(tile()).toHaveTextContent(/^H$/);
    expect(tile()).toHaveClass("rounded-tile", "size-5.5", "bg-tile-2", "text-fg-on-tile-2");
    expect(tile()).toHaveAttribute("aria-hidden", "true");
  });

  test("supports 20px sm size for the collapsed top bar", () => {
    render(<InitialTile name="sigo" size="sm" tone={1} />);
    expect(tile()).toHaveClass("size-5", "text-caption");
  });

  test("supports 16px xs size for Inbox Space rows", () => {
    render(<InitialTile name="Payments" size="xs" tone={1} />);
    expect(tile()).toHaveClass("size-4", "text-caption");
  });

  test("falls back to shared initialTileTone when tone is omitted", () => {
    render(<InitialTile name="sigo" />);
    expect(tile()).toHaveClass(`bg-tile-${initialTileTone("sigo")}`);
  });

  test("renders no letter for blank names", () => {
    render(<InitialTile name="  " tone={1} />);
    expect(tile()).toHaveTextContent(/^$/);
  });
});
