import { expect, open, test } from "nsh/test";

test("Cmd+F looks in the Task list in front, and in the terminal while the panes are", async () => {
  const done: string[] = [];
  const app = await open("./PageZoom.fixture.tsx", {
    platform: "macos",
    modules: {
      "sigo-native": {
        "SigoWebSurface.findInView": () => {
          done.push("page");
          return null;
        },
        "SigoShell.dispatch": ({ type }: { readonly type: string }) => {
          done.push(type);
          return null;
        },
      },
    },
  });
  await app.press("id:show-workbench");
  await app.keyboard.press("cmd+f");
  expect(done).toEqual(["setPaneSearchOpen"]);
  await app.press("id:show-documents");
  await app.keyboard.press("cmd+f");
  // This page has no Task list, and the terminal it covers is not searched.
  expect(done).toEqual(["setPaneSearchOpen"]);
  // Shows the page of the fixture again, which has a Task list.
  await app.press("id:show-page");
  await app.keyboard.press("cmd+f");
  expect(done).toEqual(["setPaneSearchOpen", "page"]);
});
