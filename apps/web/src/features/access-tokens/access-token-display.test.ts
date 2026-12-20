import { describe, expect, test } from "vitest";

import {
  activeTokenCount,
  createdExpiryLabel,
  expiresOnLabel,
  tokenRowDisplay,
  tokenSecondLine,
} from "./access-token-display.ts";

// Labels for the Personal access tokens list and create dialog, checked against the copy on board DeskAccessTokens
// (today on the board is Dec 9, 2026). Times sit at noon UTC so the calendar day is the same in any test time zone.

const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function summary(overrides: Partial<Parameters<typeof tokenRowDisplay>[0]> = {}) {
  return {
    id: "tok_1",
    name: "GitHub Actions deploy",
    displayPrefix: "sigo_pat_Ab3x",
    createdAt: Date.UTC(2026, 10, 12, 12),
    lastUsedAt: NOW - 2 * HOUR,
    expiresAt: Date.UTC(2027, 1, 10, 12),
    ...overrides,
  };
}

describe("tokenRowDisplay", () => {
  test("a dated token shows the masked prefix, created date, last use, and expiry date", () => {
    expect(tokenRowDisplay(summary(), NOW)).toEqual({
      prefix: "sigo_pat_Ab3x…",
      created: "Nov 12",
      used: "Last used 2 hours ago",
      expiry: { kind: "date", label: "Expires Feb 10, 2027" },
    });
  });

  test("Never expires and Never used", () => {
    const row = tokenRowDisplay(summary({ expiresAt: null, lastUsedAt: null }), NOW);
    expect(row.expiry).toEqual({ kind: "none", label: "Never expires" });
    expect(row.used).toBe("Never used");
  });

  test("within 7 days the expiry counts down in days", () => {
    expect(tokenRowDisplay(summary({ expiresAt: NOW + 3 * DAY }), NOW).expiry).toEqual({
      kind: "soon",
      label: "Expires in 3 days",
    });
    expect(tokenRowDisplay(summary({ expiresAt: NOW + 5 * HOUR }), NOW).expiry).toEqual({
      kind: "soon",
      label: "Expires in 1 day",
    });
    expect(tokenRowDisplay(summary({ expiresAt: NOW + 8 * DAY }), NOW).expiry.kind).toBe("date");
  });

  test("an expired token shows the date it expired", () => {
    const row = tokenRowDisplay(
      summary({
        createdAt: Date.UTC(2026, 7, 30, 12),
        lastUsedAt: Date.UTC(2026, 10, 28, 12),
        expiresAt: Date.UTC(2026, 10, 28, 12),
      }),
      NOW,
    );
    expect(row).toMatchObject({
      created: "Aug 30",
      used: "Last used Nov 28",
      expiry: { kind: "expired", label: "Expired Nov 28" },
    });
  });

  test("last use reads minutes, yesterday, and dates from another year with the year", () => {
    expect(tokenRowDisplay(summary({ lastUsedAt: NOW - 5 * 60 * 1000 }), NOW).used).toBe(
      "Last used 5 minutes ago",
    );
    expect(tokenRowDisplay(summary({ lastUsedAt: NOW - 30 * HOUR }), NOW).used).toBe(
      "Last used yesterday",
    );
    expect(tokenRowDisplay(summary({ lastUsedAt: NOW - 20 * 1000 }), NOW).used).toBe(
      "Last used just now",
    );
    expect(tokenRowDisplay(summary({ createdAt: Date.UTC(2025, 11, 1, 12) }), NOW).created).toBe(
      "Dec 1, 2025",
    );
  });
});

describe("tokenSecondLine", () => {
  test("a token in good standing leads with last use, then expiry", () => {
    expect(tokenSecondLine(tokenRowDisplay(summary(), NOW))).toEqual({
      lead: "Last used 2 hours ago",
      rest: "Expires Feb 10, 2027",
    });
    expect(
      tokenSecondLine(tokenRowDisplay(summary({ expiresAt: null, lastUsedAt: null }), NOW)),
    ).toEqual({ lead: "Never used", rest: "Never expires" });
  });

  test("a token close to expiry or expired leads with its expiry", () => {
    expect(
      tokenSecondLine(
        tokenRowDisplay(summary({ expiresAt: NOW + 3 * DAY, lastUsedAt: NOW - 30 * HOUR }), NOW),
      ),
    ).toEqual({ lead: "Expires in 3 days", rest: "Last used yesterday" });
    expect(
      tokenSecondLine(
        tokenRowDisplay(
          summary({
            lastUsedAt: Date.UTC(2026, 10, 28, 12),
            expiresAt: Date.UTC(2026, 10, 28, 12),
          }),
          NOW,
        ),
      ),
    ).toEqual({ lead: "Expired Nov 28", rest: "Last used Nov 28" });
  });
});

describe("create dialog labels", () => {
  test("the default 90 days from Dec 9, 2026 expires on Mar 9, 2027", () => {
    expect(expiresOnLabel(90, NOW)).toBe("Mar 9, 2027");
    expect(expiresOnLabel(365, NOW)).toBe("Dec 9, 2027");
  });

  test("the show-once dialog names the expiry or No expiry", () => {
    expect(createdExpiryLabel(Date.UTC(2027, 2, 9, 12))).toBe("expires Mar 9, 2027");
    expect(createdExpiryLabel(null)).toBe("no expiry");
  });
});

describe("activeTokenCount", () => {
  test("counts tokens that have not expired", () => {
    expect(
      activeTokenCount(
        [
          summary({ expiresAt: null }),
          summary({ expiresAt: NOW + DAY }),
          summary({ expiresAt: NOW - DAY }),
        ],
        NOW,
      ),
    ).toBe(2);
  });
});
