import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useKeptScroll } from "./use-kept-scroll.ts";

function Page({ name }: { readonly name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useKeptScroll(ref, () => name);
  return <div ref={ref} role="document" />;
}

describe("useKeptScroll", () => {
  afterEach(cleanup);

  it("opens a page where it was left, and another one at its top", () => {
    const first = render(<Page name="a" />);
    const scroller = screen.getByRole("document");
    scroller.scrollTop = 320;
    fireEvent.scroll(scroller);
    first.unmount();

    const other = render(<Page name="b" />);
    expect(screen.getByRole("document").scrollTop).toBe(0);
    other.unmount();

    render(<Page name="a" />);
    expect(screen.getByRole("document").scrollTop).toBe(320);
  });
});
