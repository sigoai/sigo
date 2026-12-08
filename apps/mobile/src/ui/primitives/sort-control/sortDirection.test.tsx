import { describe, expect, it } from "vitest";

import { SORT_ARROW_ICON, sortDirectionLabel } from "./sortDirection.ts";

describe("sortDirection", () => {
  it("升降序各对应上下箭头与读屏名", () => {
    expect(SORT_ARROW_ICON.asc).toBe("arrow-up");
    expect(SORT_ARROW_ICON.desc).toBe("arrow-down");
    expect(sortDirectionLabel("asc")).toBe("Ascending");
    expect(sortDirectionLabel("desc")).toBe("Descending");
  });
});
