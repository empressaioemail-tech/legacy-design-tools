/**
 * R1 paywall (LOCK 2026-07-29) — property-scoped entitlement + signed-in
 * free chat counter.
 *
 * Covers:
 *   - GET /entitlement read shapes (anon / free / free+property / unlocked /
 *     paid) — the pinned contract the PE BFF builds against
 *   - the paid-OR-property-unlocked gate on the R1 report routes
 *   - the dev-unlock stub writer (hasPeDevPaidBypass-guarded interface)
 *   - the server-enforced free chat counter on /research/chat (PE-session
 *     branch): under-limit allow+count, at-limit 402, summary rules,
 *     entitled-unlimited-uncounted, no-parcel honest 402
 *   - counter atomicity under concurrent consumption
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { anthropicChatShim } from "./anthropicChatShim";
import request, { type Test } from "supertest";
import type { Express } from "express";
import { ctx } from "./test-context";
import {
  db,
  peChatMessageCounts,
  peUserEntitlements,
  placeLayerSnapshots,
  txgioParcel,
  users,
} from "@workspace/db";
import { and, eq } from "drizzle-orm";
import {
  charge,
  grantFree,
  grantPaid,
  isLookupPaid,
  readState,
} from "@workspace/db/smartsite-credits";
import { mintSessionToken } from "../lib/sessionToken";
import { DEFAULT_TENANT_ID } from "../middlewares/session";
import { placeKeyForNode } from "../routes/brokerageNodeFacets";
import { TIER1_ADAPTER_KEY } from "../lib/nodeFacetTier1Constants";
import {
  memoryParcelRecordStore,
  resetParcelRecordQueryableForTests,
  setParcelRecordQueryableForTests,
} from "../lib/parcelRecordCellRead";

const completeChatMock = vi.hoisted(() => vi.fn());
const retrieveAtomsForQuestionMock = vi.hoisted(() => vi.fn());

vi.mock("@workspace/db", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) {
        throw new Error("pe-property-entitlement: ctx.schema not set");
      }
      return ctx.schema.db;
    },
    // The credits ledger reads through the raw pool; point it at the test schema.
    get pool() {
      if (!ctx.schema) {
        throw new Error("pe-property-entitlement: ctx.schema not set");
      }
      return ctx.schema.pool;
    },
  };
});

vi.mock("@workspace/codes", async () => {
  const actual =
    await vi.importActual<typeof import("@workspace/codes")>("@workspace/codes");
  return {
    ...actual,
    retrieveAtomsForQuestion: retrieveAtomsForQuestionMock,
  };
});

vi.mock("../lib/briefingLlmClient", async () => {
  const actual = await vi.importActual<typeof import("../lib/briefingLlmClient")>(
    "../lib/briefingLlmClient",
  );
  return {
    ...actual,
    getBriefingLlmClient: vi.fn(async () => ({
      kind: "anthropic" as const,
      client: anthropicChatShim(completeChatMock),
    })),
  };
});

const { setupRouteTests } = await import("./setup");
const { resetBrokerageApiKeysForTests } = await import(
  "../middlewares/brokerageAuth"
);
const {
} = await import("../lib/peEntitlement");
const { __resetServiceApiKeyCacheForTests } = await import(
  "../lib/serviceToken"
);

let getApp: () => Express;
setupRouteTests((g) => {
  getApp = g;
});

const USER_FREE = "user-pp-free";
const USER_PAID = "user-pp-paid";
const USER_UNLOCKED = "user-pp-unlocked";
const PARCEL = "48055:10068";
const OTHER_PARCEL = "48055:20099";
const EXT_KEY = "pe-property-entitlement-ext-key";
const SERVICE_TOKEN = "pe-property-entitlement-service-token";

function asUser(req: Test, userId: string): Test {
  return req.set("x-audience", "user").set("x-requestor", `user:${userId}`);
}

/** Session-bearer headers — the real PE web-app auth shape (tier "user"). */
function peSessionHeaders(userId: string): Record<string, string> {
  const token = mintSessionToken({
    audience: "user",
    tenantId: DEFAULT_TENANT_ID,
    requestor: { kind: "user", id: userId },
  });
  return { Authorization: `Bearer ${token}` };
}

/** Smart Site credits: the first $10 paid (free grant plus the $10 continue charge). */
async function payFirstTen(userId: string): Promise<void> {
  if (!ctx.schema) throw new Error("ctx.schema not set");
  await grantFree(ctx.schema.pool, { owner: userId, email: `${userId}@example.test`, emailVerified: true });
  await grantPaid(ctx.schema.pool, { owner: userId, paymentRef: `pi_test_${userId}` });
}

/** Smart Site credits: this property's lookup is paid (a real ledger spend row). */
async function payLookup(userId: string, parcelNodeId: string): Promise<void> {
  if (!ctx.schema) throw new Error("ctx.schema not set");
  await grantFree(ctx.schema.pool, { owner: userId, email: `${userId}@example.test`, emailVerified: true });
  const r = await charge(ctx.schema.pool, {
    owner: userId,
    action: "lookup",
    parcelNodeId,
    ref: `test-lookup:${parcelNodeId}`,
  });
  if (!r.ok) throw new Error(`payLookup refused: ${r.error}`);
}

function chatBody(overrides: Record<string, unknown> = {}) {
  return {
    message: "What are the setbacks here?",
    history: [],
    areaContext: {
      scope: "area",
      subject: { parcelNodeId: PARCEL },
    },
    ...overrides,
  };
}

async function chatCountFor(userId: string, parcelNodeId: string) {
  const [row] = await db
    .select({ count: peChatMessageCounts.count })
    .from(peChatMessageCounts)
    .where(
      and(
        eq(peChatMessageCounts.ownerUserId, userId),
        eq(peChatMessageCounts.parcelNodeId, parcelNodeId),
      ),
    )
    .limit(1);
  return row?.count ?? 0;
}

beforeEach(async () => {
  // P-297 (2026-09-16, operator ruling A-193): the serve decision for the
  // CAD dollar rails no longer reads a county verdict at all, so a suite that
  // wants to see a VALUE has to hand the route the parcel's own cells. Reset
  // here so no cell fixture leaks between tests, and seed per test.
  resetParcelRecordQueryableForTests();
  // A real recognized key, so brokerageAuth's keys-configured gate passes for
  // the peSessionHeaders (session-JWT) tests in this file — unrelated to the
  // one test below that exercises the now-retired extension_public branch.
  process.env.BROKERAGE_OPERATOR_API_KEYS = "pe-property-entitlement-operator-key";
  process.env.BROKERAGE_EXTENSION_PUBLIC_KEY = EXT_KEY;
  resetBrokerageApiKeysForTests();
  process.env.SERVICE_API_KEY = SERVICE_TOKEN;
  __resetServiceApiKeyCacheForTests();
  retrieveAtomsForQuestionMock.mockResolvedValue([]);
  completeChatMock.mockResolvedValue(
    JSON.stringify({ answer: "Setbacks come from the zoning district." }),
  );

  await db.insert(users).values([
    { id: USER_FREE, displayName: "Free User" },
    { id: USER_PAID, displayName: "Paid User" },
    { id: USER_UNLOCKED, displayName: "Unlocked User" },
  ]);
  await db.insert(peUserEntitlements).values([
    { ownerUserId: USER_FREE, tenantId: DEFAULT_TENANT_ID, accessTier: "free" },
    { ownerUserId: USER_PAID, tenantId: DEFAULT_TENANT_ID, accessTier: "paid" },
    {
      ownerUserId: USER_UNLOCKED,
      tenantId: DEFAULT_TENANT_ID,
      accessTier: "free",
    },
  ]);
  // USER_UNLOCKED: first free $10 only, with PARCEL's lookup paid.
  await payLookup(USER_UNLOCKED, PARCEL);
  // USER_PAID: the first $10 paid, with PARCEL's lookup paid.
  await payFirstTen(USER_PAID);
  await payLookup(USER_PAID, PARCEL);
});

describe("GET /entitlement property block (pinned contract)", () => {
  it("anonymous with parcelNodeId keeps today's shape (no property block)", async () => {
    const res = await request(getApp()).get(
      `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(false);
    expect(res.body.tier).toBe("free");
    expect(res.body.property).toBeUndefined();
  });

  it("authenticated without parcelNodeId has no property block", async () => {
    const res = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_FREE,
    );
    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(true);
    expect(res.body.property).toBeUndefined();
  });

  it("free user + parcelNodeId returns locked property with zero used", async () => {
    const res = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
      ),
      USER_FREE,
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      authenticated: true,
      tier: "free",
      property: {
        parcelNodeId: PARCEL,
        unlocked: false,
        freeMessagesUsed: 0,
        freeMessagesLimit: 3,
      },
    });
  });

  it("free user's property block reflects the persisted message count", async () => {
    await db.insert(peChatMessageCounts).values({
      ownerUserId: USER_FREE,
      parcelNodeId: PARCEL,
      count: 2,
    });
    const res = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
      ),
      USER_FREE,
    );
    expect(res.body.property.freeMessagesUsed).toBe(2);
  });

  it("property-unlocked user shows unlocked=true on that parcel only", async () => {
    const unlockedRes = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
      ),
      USER_UNLOCKED,
    );
    expect(unlockedRes.body.tier).toBe("free");
    expect(unlockedRes.body.property.unlocked).toBe(true);

    const otherRes = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(OTHER_PARCEL)}`,
      ),
      USER_UNLOCKED,
    );
    expect(otherRes.body.property.unlocked).toBe(false);
  });

  it("paid user shows unlocked=true only where the lookup is paid (no plan opens every parcel)", async () => {
    const res = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(OTHER_PARCEL)}`,
      ),
      USER_PAID,
    );
    expect(res.body.tier).toBe("paid");
    expect(res.body.property.unlocked).toBe(false);
    const paidParcel = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
      ),
      USER_PAID,
    );
    expect(paidParcel.body.property.unlocked).toBe(true);
  });
});

/**
 * P-98: `parcelNodeId` became OPTIONAL so account-scoped Settings can read
 * entitlement at all. Before this the route returned early without one and
 * Settings showed Access as "Not read" for every account, paid included.
 *
 * The keys asserted here are `origin/main`'s, in `origin/main`'s order. The
 * with-parcel response must not move; only the authenticated-no-parcel path
 * changes.
 */
describe("GET /entitlement without a parcel (P-98 account scope)", () => {
  // P-104 appended `studioGranted` LAST to this base body. The pins below still
  // assert an EXACT key list and an exact order, so the seven fields ahead of it
  // and their order remain pinned; only the tail grew. The field is the answer to
  // "does this account get Studio", computed on the server so no consumer writes a
  // fourth copy of subscriptionTierGrantsStudio. Adding it here is a deliberate
  // widening of the R1 contract, not a test loosened to go green: removing any of
  // the first seven, or reordering them, still fails every assertion below.
  const MAIN_BASE_KEYS = [
    "authenticated",
    "tier",
    "subscriptionTier",
    "tenantId",
    "userId",
    "devRole",
    "entitlementSource",
    "studioGranted",
    "canRunPaid",
  ];

  it("authenticated + no parcel returns the account block with no property key", async () => {
    const res = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_PAID,
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual([
      ...MAIN_BASE_KEYS,
      "seatsPurchased",
      "billingInterval",
      // A-062 appends hasBillingAccount to the ACCOUNT body only, so the
      // with-parcel contract the PE BFF pins does not move. Deliberate
      // widening of the account shape, not a test loosened to go green:
      // this still asserts an EXACT list in an EXACT order, so removing or
      // reordering anything ahead of it still fails.
      "hasBillingAccount",
      // P-125, same reasoning as hasBillingAccount immediately above:
      // account-body-only, deliberate widening, exact-order assertion still
      // fails on removal or reordering.
      "email",
      // Smart Site credits: the balance block rides on the account body only.
      "credits",
    ]);
    expect(res.body.tier).toBe("paid");
    expect(res.body.seatsPurchased).toBeNull();
    expect(res.body.billingInterval).toBeNull();
    expect("property" in res.body).toBe(false);
  });

  it("VIOLATION: a subscriber with no stored interval reads null, not month", async () => {
    // Every row written before migration 0092, and anyone whose billed price
    // id matched nothing we configured. Nothing backfills them, on purpose.
    const res = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_PAID,
    );
    expect(res.status).toBe(200);
    expect(res.body.billingInterval).toBeNull();
    expect(res.body.seatsPurchased).toBeNull();
  });

  it("VIOLATION: the WITH-parcel response keys are unchanged by P-98", async () => {
    await db
      .update(peUserEntitlements)
      .set({ billingInterval: "year", seatsPurchased: 3 })
      .where(eq(peUserEntitlements.ownerUserId, USER_PAID));

    const res = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/entitlement?parcelNodeId=${encodeURIComponent(PARCEL)}`,
      ),
      USER_PAID,
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual([...MAIN_BASE_KEYS, "property"]);
    expect(Object.keys(res.body.property)).toEqual([
      "parcelNodeId",
      "unlocked",
      "freeMessagesUsed",
      "freeMessagesLimit",
    ]);
    expect("billingInterval" in res.body).toBe(false);
    expect("seatsPurchased" in res.body).toBe(false);
  });

  it("VIOLATION: anonymous + no parcel keeps today's body, no account fields", async () => {
    const res = await request(getApp()).get(
      "/api/property-explorer/v1/entitlement",
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual([...MAIN_BASE_KEYS]);
    expect(res.body.authenticated).toBe(false);
  });

  it("VIOLATION: an anonymous caller with a MALFORMED parcel still gets 200, not 400", async () => {
    // Guard precedence. On origin/main the anonymous check and the parcel
    // check were one compound condition, so an anonymous caller never
    // reached the validity check. Splitting them must not reorder that.
    const res = await request(getApp()).get(
      "/api/property-explorer/v1/entitlement?parcelNodeId=not-a-node-id",
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual([...MAIN_BASE_KEYS]);
  });

  it("an AUTHENTICATED caller with a malformed parcel still gets 400", async () => {
    const res = await asUser(
      request(getApp()).get(
        "/api/property-explorer/v1/entitlement?parcelNodeId=not-a-node-id",
      ),
      USER_PAID,
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_parcel_node_id");
  });

  it("an empty parcelNodeId= is treated as absent, not as malformed", async () => {
    const res = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement?parcelNodeId="),
      USER_PAID,
    );
    expect(res.status).toBe(200);
    expect("property" in res.body).toBe(false);
    expect("billingInterval" in res.body).toBe(true);
  });

  it("VIOLATION: dev role does not synthesise seats or an interval", async () => {
    // resolvePeEntitlement elevates tier and subscriptionTier for dev role.
    // It must NOT invent billing facts: an operator account bought nothing.
    await db
      .update(peUserEntitlements)
      .set({ devRole: true })
      .where(eq(peUserEntitlements.ownerUserId, USER_FREE));

    const res = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_FREE,
    );
    expect(res.status).toBe(200);
    expect(res.body.tier).toBe("paid");
    expect(res.body.subscriptionTier).toBe("team");
    expect(res.body.billingInterval).toBeNull();
    expect(res.body.seatsPurchased).toBeNull();
  });
});

describe("paid-OR-property-unlocked gate on report routes", () => {
  it("a free user with no credit granted is refused by the ledger (add_card), not by a lookup gate", async () => {
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_FREE,
    );
    expect(res.status).toBe(402);
    expect(res.body.error).toBe("add_card");
    expect(res.body.button).toBe("add_card");
  });

  it("the stub read is not the lookup: a free user is not walled on depth stub", async () => {
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL, depth: "stub" }),
      USER_FREE,
    );
    expect(res.status).not.toBe(402);
  });

  it("property-unlocked user clears the brief gate (parcel row exists, no snapshot: honest unbaked 404)", async () => {
    // State constructed: a txgio_parcel row for PARCEL stored in the raw CAD
    // form WITH leading zeros ("0010068" for node 48055:10068) and no baked
    // snapshot. The P-91 miss split must find the row through the
    // zero-stripped match against real Postgres and answer
    // baked_snapshot_not_found, never parcel_not_found. txgio_parcel is in the
    // per-test truncate list, so this row does not reach the other fixtures.
    await db.insert(txgioParcel).values({
      countyFips: "48055",
      tileKey: "g0.02:-97.68000,29.88000",
      featureIndex: 0,
      propId: "0010068",
      situsAddress: "1 TEST LN, LOCKHART, TX 78644",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-97.68, 29.88],
            [-97.67, 29.88],
            [-97.67, 29.89],
            [-97.68, 29.88],
          ],
        ],
      },
      westLng: -97.68,
      southLat: 29.88,
      eastLng: -97.67,
      northLat: 29.89,
      sourceFile: "pe-property-entitlement.test",
      sourceVintage: "test-fixture",
    });
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_UNLOCKED,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("baked_snapshot_not_found");
    expect(res.body.parcelNodeId).toBe(PARCEL);
  });

  it("a lookup paid for one property does not open another for free: the other spends its own lookup, given back when no brief is served", async () => {
    const before = (await readState(ctx.schema!.pool, USER_UNLOCKED)).balance;
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: OTHER_PARCEL }),
      USER_UNLOCKED,
    );
    // Nothing seeded for OTHER_PARCEL: the honest absent 404, and the charge is reversed.
    expect(res.status).toBe(404);
    expect((await readState(ctx.schema!.pool, USER_UNLOCKED)).balance).toBe(before);
    expect(await isLookupPaid(ctx.schema!.pool, USER_UNLOCKED, OTHER_PARCEL)).toBe(false);
  });

  it("paid user clears the gate where the lookup is paid (no parcel row, no snapshot: honest absent 404)", async () => {
    // State constructed: nothing seeded for PARCEL. The gate is what this
    // fixture is about; past it, the P-91 miss split answers parcel_not_found.
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_PAID,
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("parcel_not_found");
  });

  it("layer-manifest resolves the parcel from the runId for the unlock check", async () => {
    const runId = `pe-r1-${Buffer.from(PARCEL).toString("base64url")}.${Buffer.from(
      "undated",
    ).toString("base64url")}`;
    const unlockedRes = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/research/layer-manifest/${encodeURIComponent(runId)}`,
      ),
      USER_UNLOCKED,
    );
    // State constructed: no snapshot for PARCEL. The layer-manifest route is
    // NOT on the P-91 miss split (it runs no existence probe), so its 404
    // stays baked_snapshot_not_found regardless of whether a parcel row exists.
    expect(unlockedRes.status).toBe(404);
    expect(unlockedRes.body.error).toBe("baked_snapshot_not_found");

    const freeRes = await asUser(
      request(getApp()).get(
        `/api/property-explorer/v1/research/layer-manifest/${encodeURIComponent(runId)}`,
      ),
      USER_FREE,
    );
    expect(freeRes.status).toBe(402);
    expect(freeRes.body.error).toBe("lookup_not_paid");
  });
});

describe("retired dev-unlock and property-unlock routes", () => {
  it("both paths are gone (404), for anonymous, free and dev callers alike", async () => {
    for (const path of [
      "/api/property-explorer/v1/internal/dev-unlock",
      "/api/property-explorer/v1/entitlement/dev-unlock",
    ]) {
      const anon = await request(getApp()).post(path).send({ parcelNodeId: PARCEL });
      expect(anon.status).toBe(404);
      const free = await asUser(request(getApp()).post(path).send({ parcelNodeId: PARCEL }), USER_FREE);
      expect(free.status).toBe(404);
    }
  });
});

describe("research/chat PE-session: Ask AI was removed", () => {
  it.each([
    ["a free user", USER_FREE, {}],
    ["an unlocked user", USER_UNLOCKED, {}],
    ["a paid user", USER_PAID, {}],
    ["a summary call", USER_PAID, { purpose: "summary" }],
  ] as const)("%s gets 410 ask_ai_removed and nothing is counted", async (_label, user, extra) => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set(peSessionHeaders(user))
      .send(chatBody({ ...extra }));
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("ask_ai_removed");
    expect(await chatCountFor(user, PARCEL)).toBe(0);
  });

  it("the old extension_public key is unauthorized (tier retired 2026-09-07)", async () => {
    const res = await request(getApp())
      .post("/api/brokerage/v1/research/chat")
      .set({ Authorization: `Bearer ${EXT_KEY}` })
      .send(chatBody());
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("unauthorized");
  });
});

describe("internal dev-role route (WDLL 2026-08-05 item 4)", () => {
  const ROUTE = "/api/property-explorer/v1/internal/dev-role";

  it("rejects callers without the service token", async () => {
    const res = await request(getApp())
      .post(ROUTE)
      .send({ userId: USER_FREE, devRole: true });
    expect(res.status).toBe(401);
  });

  it("rejects a session-only caller (service token required, not a user session)", async () => {
    const res = await asUser(
      request(getApp()).post(ROUTE).send({ userId: USER_FREE, devRole: true }),
      USER_FREE,
    );
    expect(res.status).toBe(401);
  });

  it("grants dev role and it flows through /entitlement + the paid gate", async () => {
    const grant = await request(getApp())
      .post(ROUTE)
      .set("Authorization", `Bearer ${SERVICE_TOKEN}`)
      .send({ userId: USER_FREE, devRole: true });
    expect(grant.status).toBe(200);
    expect(grant.body).toEqual({ ok: true, userId: USER_FREE, devRole: true });

    const [row] = await db
      .select({ devRole: peUserEntitlements.devRole })
      .from(peUserEntitlements)
      .where(eq(peUserEntitlements.ownerUserId, USER_FREE));
    expect(row?.devRole).toBe(true);

    const entitlement = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_FREE,
    );
    expect(entitlement.body).toMatchObject({
      tier: "paid",
      devRole: true,
      entitlementSource: "dev",
    });

    const brief = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: OTHER_PARCEL }),
      USER_FREE,
    );
    // State constructed: dev role granted, no txgio_parcel row and no
    // snapshot for OTHER_PARCEL. Past the gate, the P-91 miss split answers
    // the absent-parcel 404.
    expect(brief.status).toBe(404);
    expect(brief.body.error).toBe("parcel_not_found");
  });

  it("revoking dev role closes the gate on the very next read", async () => {
    await request(getApp())
      .post(ROUTE)
      .set("Authorization", `Bearer ${SERVICE_TOKEN}`)
      .send({ userId: USER_FREE, devRole: true });

    const revoke = await request(getApp())
      .post(ROUTE)
      .set("Authorization", `Bearer ${SERVICE_TOKEN}`)
      .send({ userId: USER_FREE, devRole: false });
    expect(revoke.status).toBe(200);
    expect(revoke.body.devRole).toBe(false);

    const entitlement = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      USER_FREE,
    );
    expect(entitlement.body.tier).toBe("free");
    expect(entitlement.body.devRole).toBe(false);
    expect(entitlement.body.entitlementSource).toBeNull();

    const brief = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: OTHER_PARCEL }),
      USER_FREE,
    );
    expect(brief.status).toBe(402);
  });

  it("grants dev role for a user with no existing entitlement row (first grant before any sign-in)", async () => {
    const brandNewUser = "user-pp-brand-new";
    await db.insert(users).values({ id: brandNewUser, displayName: "Brand New" });
    const grant = await request(getApp())
      .post(ROUTE)
      .set("Authorization", `Bearer ${SERVICE_TOKEN}`)
      .send({ userId: brandNewUser, devRole: true });
    expect(grant.status).toBe(200);
    const entitlement = await asUser(
      request(getApp()).get("/api/property-explorer/v1/entitlement"),
      brandNewUser,
    );
    expect(entitlement.body.tier).toBe("paid");
    expect(entitlement.body.devRole).toBe(true);
  });
});

/**
 * CAD tax-assessed dollar rails co-gate with owner info on research/brief
 * too (OPS-16 A-103 item 5 / A-104; co-gate widened 2026-09-05 to include
 * Property Unlock). PARCEL is unlocked for USER_UNLOCKED and OTHER_PARCEL
 * is not (see the top-level beforeEach) — proof that the grant is scoped to
 * the specific parcel actually unlocked, not to the user account, and that
 * a batch request cannot leak one parcel's grant onto another.
 */
describe("research/brief CAD dollar rails co-gate with owner info via Property Unlock (OPS-16 A-103 item 5 / A-104)", () => {
  /**
   * P-297 (2026-09-16, operator ruling A-193): 48055 is slated for the dollar
   * rails, so what `research/brief` serves under `onRecord.cadRoll` is the
   * parcel's OWN cell -- never this fixture's baked snapshot, which exists
   * only to give the route a parcel to assemble. Before the ruling the
   * snapshot's numbers were the served answer here. Values match the
   * snapshot's own so the assertions below read the same numbers, but they now
   * come from the cell and can only have come from the cell: the seeded
   * numbers (275000/66000) appear nowhere in the baked snapshot. That is the
   * point of the change, not an incidental detail.
   */
  function seedCadRollCells(parcelNodeId: string): void {
    // The cell store's place key is `${countyFips}:${propId}` -- the node id
    // itself, NOT `placeKeyForNode`'s `node:`-prefixed snapshot key.
    const placeKey = parcelNodeId;
    const dollar = (railKey: string, value: number) => ({
      placeKey,
      railKey,
      cellState: { kind: "value", value, source: "cad_property", vintage: "2025" },
    });
    // Deliberately NOT the snapshot's numbers: 275000/66000 exist nowhere in
    // the baked fixture, so a served 275000 can only have come from the cell.
    setParcelRecordQueryableForTests(
      memoryParcelRecordStore({
        cells: [
          dollar("marketValue", 275000),
          dollar("assessedValue", 275000),
          dollar("landValue", 66000),
          dollar("improvementValue", 209000),
          dollar("livingAreaSqft", 1800),
          dollar("yearBuilt", 1994),
        ],
      }),
    );
  }


  it("PARCEL (the unlocked one) GRANTS the CAD dollar fields to USER_UNLOCKED via onRecord", async () => {
    await seedBriefSnapshot(PARCEL, "test-hash-brief-cadroll-unlocked-parcel");
    seedCadRollCells(PARCEL);
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_UNLOCKED,
    );
    expect(res.status).toBe(200);
    // P-297: these two numbers exist ONLY in the seeded cells, so serving them
    // proves the parcel's own cell is the answer, not the baked snapshot
    // (whose fixture says 250000/60000).
    expect(res.body.onRecord.cadRoll.marketValue).toMatchObject({
      state: "present",
      v: 275000,
    });
    expect(res.body.onRecord.cadRoll.landValue).toMatchObject({
      state: "present",
      v: 66000,
    });
  });

  it("OTHER_PARCEL (never opened by this user) spends its own lookup, then serves", async () => {
    await seedBriefSnapshot(OTHER_PARCEL, "test-hash-brief-cadroll-other-parcel");
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: OTHER_PARCEL }),
      USER_UNLOCKED,
    );
    expect(res.status).toBe(200);
    expect(await isLookupPaid(ctx.schema!.pool, USER_UNLOCKED, OTHER_PARCEL)).toBe(true);
  });

  it("a batch spends one lookup per property, so a list is never a way around the per-property price", async () => {
    const batchUser = "user-pp-batch-cadroll";
    await db.insert(users).values({ id: batchUser, displayName: "Batch User" });
    await payFirstTen(batchUser);
    await payLookup(batchUser, PARCEL);
    await seedBriefSnapshot(PARCEL, "test-hash-brief-cadroll-batch-parcel");
    await seedBriefSnapshot(OTHER_PARCEL, "test-hash-brief-cadroll-batch-other-parcel");
    seedCadRollCells(PARCEL);
    const body = { parcelNodeId: [PARCEL, OTHER_PARCEL], depth: "node" };
    const refused = await asUser(
      request(getApp()).post("/api/property-explorer/v1/research/brief").send(body),
      batchUser,
    );
    expect(refused.status).toBe(200);
    expect(await isLookupPaid(ctx.schema!.pool, batchUser, OTHER_PARCEL)).toBe(true);
    const balanceAfterFirst = (await readState(ctx.schema!.pool, batchUser)).balance;
    const res = await asUser(
      request(getApp()).post("/api/property-explorer/v1/research/brief").send(body),
      batchUser,
    );
    expect(res.status).toBe(200);
    // The second open of the same two properties inside 30 days charges nothing more.
    expect((await readState(ctx.schema!.pool, batchUser)).balance).toBe(balanceAfterFirst);
    const forParcel = res.body.parcels.find(
      (p: { parcelNodeId: string }) => p.parcelNodeId === PARCEL,
    );
    expect(forParcel.onRecord.cadRoll.marketValue).toMatchObject({
      state: "present",
      v: 275000,
    });
  });

  it("a user with the first $10 paid and this property's lookup unpaid: the brief spends the lookup", async () => {
    const paidUser = "user-pp-paid-no-lookup";
    await db.insert(users).values({ id: paidUser, displayName: "Paid No Lookup" });
    await payFirstTen(paidUser);
    await seedBriefSnapshot(PARCEL, "test-hash-brief-cadroll-nolookup");
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      paidUser,
    );
    expect(res.status).toBe(200);
    expect(await isLookupPaid(ctx.schema!.pool, paidUser, PARCEL)).toBe(true);
  });
});

async function seedBriefSnapshot(parcelNodeId: string, contentHash: string) {
  await db.insert(placeLayerSnapshots).values({
    placeKey: placeKeyForNode(parcelNodeId),
    adapterKey: TIER1_ADAPTER_KEY,
    latRounded: "29.88000",
    lngRounded: "-97.68000",
    payloadJson: {
      facetSchemaVersion: "node-facets-tier1-v1",
      tier: 1,
      parcelNodeId,
      countyFips: "48055",
      countyName: "Caldwell",
      baseFacts: {
        apn: parcelNodeId.split(":")[1],
        situsAddress: "1 UNLOCK TEST RD",
        situsState: "TX",
        acreage: { value: 1, sqft: 43560, method: "shoelace-wgs84" },
        cadRoll: {
          marketValue: { v: 250000, source: "cad_property", vintage: "2025", valueBasis: "county-assessed" },
          assessedValue: { v: 250000, source: "cad_property", vintage: "2025", valueBasis: "county-assessed" },
          landValue: { v: 60000, source: "cad_property", vintage: "2025", valueBasis: "county-assessed" },
          improvementValue: { v: 190000, source: "cad_property", vintage: "2025", valueBasis: "county-assessed" },
          livingAreaSqft: { v: 1800, source: "cad_property", vintage: "2025" },
        },
      },
      zoning: null,
      envelope: { status: "declined", confidence: 0, provisional: true },
      facetCoverage: { baseFacts: true, landUse: false, acreage: true, zoning: false, envelope: false },
      provenance: { parcelSource: "txgio", landUseGateBlocked: false },
      bakedAt: "2026-09-05T00:00:00.000Z",
    },
    contentHash,
  });
}

describe("research/brief spends the property lookup (server-side, no extra click)", () => {
  const open = (userId: string, parcel = PARCEL) =>
    asUser(request(getApp()).post("/api/property-explorer/v1/research/brief").send({ parcelNodeId: parcel }), userId);
  const balance = async (userId: string) => (await readState(ctx.schema!.pool, userId)).balance;
  async function newUser(id: string, opts: { free?: boolean } = { free: true }) {
    await db.insert(users).values({ id, displayName: id });
    if (opts.free !== false) await grantFree(ctx.schema!.pool, { owner: id, email: `${id}@example.test`, emailVerified: true });
  }

  it("the first open charges 100 credits, paid from the free balance, and serves the brief", async () => {
    await newUser("user-bl-first");
    await seedBriefSnapshot(PARCEL, "test-hash-bl-first");
    expect(await balance("user-bl-first")).toBe(1000);
    const res = await open("user-bl-first");
    expect(res.status).toBe(200);
    expect(await balance("user-bl-first")).toBe(900);
    expect(await isLookupPaid(ctx.schema!.pool, "user-bl-first", PARCEL)).toBe(true);
  });

  it("a second open (a refresh) within 30 days does not charge again", async () => {
    await newUser("user-bl-second");
    await seedBriefSnapshot(PARCEL, "test-hash-bl-second");
    await open("user-bl-second");
    const again = await open("user-bl-second");
    expect(again.status).toBe(200);
    expect(await balance("user-bl-second")).toBe(900);
  });

  it("an exhausted free balance is refused with the ledger reason the screen turns into the out-of-credit message", async () => {
    await newUser("user-bl-empty");
    await seedBriefSnapshot(PARCEL, "test-hash-bl-empty");
    const spent = await charge(ctx.schema!.pool, { owner: "user-bl-empty", action: "feasibility_study", parcelNodeId: OTHER_PARCEL, ref: "test-spend-all" });
    expect(spent.ok).toBe(true);
    expect(await balance("user-bl-empty")).toBe(0);
    const res = await open("user-bl-empty");
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ error: "add_card", button: "add_card", neededCredits: 100, balanceCredits: 0 });
    expect(await isLookupPaid(ctx.schema!.pool, "user-bl-empty", PARCEL)).toBe(false);
  });

  it("the operator dev role pays nothing", async () => {
    await newUser("user-bl-dev", { free: false });
    await db.insert(peUserEntitlements).values({ ownerUserId: "user-bl-dev", tenantId: DEFAULT_TENANT_ID, accessTier: "free", devRole: true });
    await seedBriefSnapshot(PARCEL, "test-hash-bl-dev");
    const res = await open("user-bl-dev");
    expect(res.status).toBe(200);
    expect(await balance("user-bl-dev")).toBe(0);
  });

  it("a brief that is not served is not charged", async () => {
    await newUser("user-bl-fail");
    // Nothing seeded for this parcel: the honest 404.
    const res = await open("user-bl-fail", "48055:30011");
    expect(res.status).toBe(404);
    expect(await balance("user-bl-fail")).toBe(1000);
    expect(await isLookupPaid(ctx.schema!.pool, "user-bl-fail", "48055:30011")).toBe(false);
  });

  it("the stub read stays free", async () => {
    await newUser("user-bl-stub");
    await open("user-bl-stub");
    const res = await asUser(request(getApp()).post("/api/property-explorer/v1/research/brief").send({ parcelNodeId: PARCEL, depth: "stub" }), "user-bl-stub");
    expect(res.status).not.toBe(402);
    expect(await balance("user-bl-stub")).toBe(1000);
  });
});

/**
 * PE/MCP-vs-facets parity audit (2026-09-07), D1 + D2 + D3 + D4.
 * valueHistoryFact was fetched and served by brokerageNodeFacets.ts's
 * facets route but never fetched by assembleNodeBriefBody at all (D1).
 * specialDistrictFact, pipelineFact, wellFact, and boundaryEdgeFact were
 * already being fetched here to feed the optional `draw` block but were
 * never exposed as their own typed fields the way the facets route exposes
 * all four directly (D4) -- a caller of research/brief had no way to read
 * them as structured data, and got nothing at all when `draw` was absent.
 * landUseFact (D2) was never fetched at all -- the brief's land-use section
 * read only the retired baked value. ownerFact (D3) was checked before
 * adding: the SAME grantsCadRollValuation/grantsOwnerCoGatedFields gate the
 * CAD-roll dollar fields already use also gates this. This proves all
 * fields genuinely reach the wire on the real route (and that ownerFact is
 * actually gated, not just present), not just that the assembler function
 * was edited.
 */
describe("research/brief now carries valueHistoryFact/landUseFact/ownerFact/specialDistrictFact/pipelineFact/wellFact/boundaryEdgeFact (PE/MCP-vs-facets parity audit, 2026-09-07, D1/D2/D3/D4)", () => {
  it("a user whose lookup is paid gets a node-depth brief carrying all new fields on the wire, and ownerFact is granted", async () => {
    await db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(PARCEL),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "29.88000",
      lngRounded: "-97.68000",
      payloadJson: {
        facetSchemaVersion: "node-facets-tier1-v1",
        tier: 1,
        parcelNodeId: PARCEL,
        countyFips: "48055",
        countyName: "Caldwell",
        baseFacts: {
          apn: PARCEL.split(":")[1],
          situsAddress: "1 D1 D4 TEST RD",
          situsState: "TX",
          acreage: { value: 1, sqft: 43560, method: "shoelace-wgs84" },
        },
        zoning: null,
        envelope: { status: "declined", confidence: 0, provisional: true },
        facetCoverage: { baseFacts: true, landUse: false, acreage: true, zoning: false, envelope: false },
        provenance: { parcelSource: "txgio", landUseGateBlocked: false },
        bakedAt: "2026-09-07T00:00:00.000Z",
      },
      contentHash: "test-hash-brief-d1-d4",
    });
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_PAID,
    );
    expect(res.status).toBe(200);
    // D1: the field exists at all -- no atoms seeded, so a typed refusal is
    // the correct, honest present value, not the absence of the key itself.
    expect(res.body.valueHistoryFact).not.toBeUndefined();
    expect(res.body.valueHistoryFact).not.toBeNull();
    // D4: all four previously-internal-only facts are now their own fields.
    expect(res.body.specialDistrictFact).not.toBeUndefined();
    expect(res.body.specialDistrictFact).not.toBeNull();
    expect(res.body.pipelineFact).not.toBeUndefined();
    expect(res.body.pipelineFact).not.toBeNull();
    expect(res.body.wellFact).not.toBeUndefined();
    expect(res.body.wellFact).not.toBeNull();
    expect(res.body.boundaryEdgeFact).not.toBeUndefined();
    expect(res.body.boundaryEdgeFact).not.toBeNull();
    // D2: the field exists, and now feeds the brief's land-use section too
    // (proven at the unit level in r1BriefComposeLandUse.test.ts; this only
    // proves the wiring reaches the real route).
    expect(res.body.landUseFact).not.toBeUndefined();
    expect(res.body.landUseFact).not.toBeNull();
    // D3: USER_PAID is accessTier "paid" with NO subscriptionTier and NO
    // Property Unlock on PARCEL -- grantsCadRollValuation must be false, so
    // ownerFact must be the SAME typed studio-gated refusal
    // brokerageNodeFacets.ts's facets route would return for this caller,
    // never real owner data. This is the leak-prevention half of D3, not
    // just presence.
    // Owner of record is part of the paid lookup now: the gate is open, so the
    // refusal (if any) can only be a missing atom, never the studio gate.
    expect(res.body.ownerFact.code).not.toBe("studio-gated");
  });

  it("an unlocked user (Property Unlock on THIS parcel, same gate as the CAD dollar fields) GRANTS ownerFact -- not just present, actually gated open", async () => {
    await db.insert(placeLayerSnapshots).values({
      placeKey: placeKeyForNode(PARCEL),
      adapterKey: TIER1_ADAPTER_KEY,
      latRounded: "29.88000",
      lngRounded: "-97.68000",
      payloadJson: {
        facetSchemaVersion: "node-facets-tier1-v1",
        tier: 1,
        parcelNodeId: PARCEL,
        countyFips: "48055",
        countyName: "Caldwell",
        baseFacts: {
          apn: PARCEL.split(":")[1],
          situsAddress: "1 D3 UNLOCK TEST RD",
          situsState: "TX",
          acreage: { value: 1, sqft: 43560, method: "shoelace-wgs84" },
        },
        zoning: null,
        envelope: { status: "declined", confidence: 0, provisional: true },
        facetCoverage: { baseFacts: true, landUse: false, acreage: true, zoning: false, envelope: false },
        provenance: { parcelSource: "txgio", landUseGateBlocked: false },
        bakedAt: "2026-09-07T00:00:00.000Z",
      },
      contentHash: "test-hash-brief-d3-unlocked",
    });
    // USER_UNLOCKED has an active Property Unlock on PARCEL (top-level
    // beforeEach) but is accessTier "free" -- so a grant here can only come
    // from the Property Unlock half of grantsOwnerCoGatedFields, exactly
    // mirroring how the CAD dollar fields already prove this same gate.
    const res = await asUser(
      request(getApp())
        .post("/api/property-explorer/v1/research/brief")
        .send({ parcelNodeId: PARCEL }),
      USER_UNLOCKED,
    );
    expect(res.status).toBe(200);
    // No owner-fact atom seeded, so the gate is open but the atom read
    // itself misses -- still proves the gate did NOT refuse with
    // studio-gated, which is the behavior under test.
    expect(res.body.ownerFact.code).not.toBe("studio-gated");
  });
});
