import { expect, it } from "vitest";

import { shownComputer, spacesFilterMenu, spacesFilterStore } from "./spaces-filter.ts";

const MAC = { id: "mac", name: "MacBook Pro", online: true };
const VPS = { id: "vps", name: "vps-tokyo", online: false };

it("offers no filter while there is only one computer, and then shows it whatever was chosen", () => {
  expect(spacesFilterMenu({ kind: "all" }, [MAC])).toBeUndefined();
  expect(shownComputer({ kind: "computer", id: "vps" }, [MAC])).toBeUndefined();
});

it("names what is shown, checks it, and says which computers are offline", () => {
  const menu = spacesFilterMenu({ kind: "computer", id: "vps" }, [MAC, VPS]);
  expect(menu?.title).toBe("vps-tokyo");
  expect(menu?.actions.map(({ title, checked }) => [title, checked])).toEqual([
    ["All computers", false],
    ["MacBook Pro", false],
    ["vps-tokyo (Offline)", true],
  ]);
  menu?.actions[1]?.onPress();
  expect(spacesFilterStore.getState()).toEqual({ kind: "computer", id: "mac" });
  menu?.actions[0]?.onPress();
  expect(spacesFilterStore.getState()).toEqual({ kind: "all" });
});

it("goes back to all computers when the chosen one left the account", () => {
  const menu = spacesFilterMenu({ kind: "computer", id: "gone" }, [MAC, VPS]);
  expect(menu?.title).toBe("All computers");
  expect(menu?.actions[0]?.checked).toBe(true);
});
