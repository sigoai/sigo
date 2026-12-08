import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import { PortalContainerProvider, portalScopeId } from "./portal-container.tsx";

afterEach(() => {
  document.querySelectorAll("[data-test-portal]").forEach((node) => node.remove());
});

describe("portal container", () => {
  test("浮层挂到 Provider 指定的容器", () => {
    const container = document.createElement("div");
    container.setAttribute("data-test-portal", "");
    document.body.appendChild(container);

    render(
      <PortalContainerProvider container={container}>
        <Dialog defaultOpen>
          <DialogContent>
            <DialogTitle>Contained dialog</DialogTitle>
          </DialogContent>
        </Dialog>
      </PortalContainerProvider>,
    );

    const dialog = screen.getByRole("dialog", { name: "Contained dialog" });
    expect(container.contains(dialog)).toBe(true);
  });

  test("挂载点标识稳定且相互独立", () => {
    const first = document.createElement("div");
    const second = document.createElement("div");

    expect(portalScopeId(null)).toBe("body");
    expect(portalScopeId(first)).toBe(portalScopeId(first));
    expect(portalScopeId(first)).not.toBe(portalScopeId(second));
  });
});
