/** QA 12-29 item 12: AuthKit access tokens carry no email, so it is read from the account. */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Each select() takes the next row set, in the order the code under test reads them. */
const rows: unknown[][] = [];
vi.mock("@workspace/db", () => {
  const chain = () => ({ from: () => ({ where: () => ({ limit: async () => rows.shift() ?? [] }) }) });
  return { db: { select: chain }, users: {}, peUserIdentities: {}, peUserEntitlements: {} };
});

import { resolveSmartsiteUserFromClaims } from "../src/identity.js";

beforeEach(() => {
  rows.length = 0;
});

describe("resolveSmartsiteUserFromClaims email", () => {
  it("returns the user row's email", async () => {
    rows.push([{ id: "u1", email: "a@example.com" }], []);
    await expect(resolveSmartsiteUserFromClaims({ subject: "u1" })).resolves.toMatchObject({ ok: true, email: "a@example.com" });
  });

  it("falls back to a sign-in identity's email", async () => {
    rows.push([{ id: "u1", email: null }], [], [{ email: "b@example.com" }]);
    await expect(resolveSmartsiteUserFromClaims({ subject: "u1" })).resolves.toMatchObject({ ok: true, email: "b@example.com" });
  });

  it("is null when the account has none", async () => {
    rows.push([{ id: "u1", email: null }], [], []);
    await expect(resolveSmartsiteUserFromClaims({ subject: "u1" })).resolves.toMatchObject({ ok: true, email: null });
  });
});
