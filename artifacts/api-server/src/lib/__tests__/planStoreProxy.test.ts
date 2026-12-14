/**
 * Site to house: the plan store proxy. The token never leaves, unknown fields
 * are stripped, and "the store is not there" is always not-available.
 */
import { describe, expect, it, vi } from "vitest";
import {
  NOT_AVAILABLE,
  PLAN_STORE_URL,
  resolvePlanStoreToken,
  sanitizePlanSearchRequest,
  searchPlansViaStore,
} from "../planStoreProxy";

const TOKEN = "tok_SECRET_123";
const env = { NAEVUS_B1_APP_KEY: TOKEN };
const FIT = { fit: { maxWidthFt: 94, maxDepthFt: 45, allowMirror: true } };
const storeOk = { totalFit: 1, totalPlansInStore: 3, plans: [{ offerId: "o1", title: "The Cedar" }], nextCursor: null };

function reply(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

const listing = {
  offerId: "o1", title: "The Cedar", designer: { id: "d_ab", name: null, email: "x@y.z" },
  plan: { footprintWidthFt: 56, footprintDepthFt: 42, stories: 1, beds: 3, baths: 2, heatedSqFt: 1580, mirrorable: true, secretNote: "no", garage: { bays: 2, side: "right", entry: "side-entry", extra: 1 } },
  fit: { spareWidthFt: 38, spareDepthFt: 3, method: "bounding_box", internal: true },
  terms: { price: "set by designer" }, previewUrl: null, link: "https://naevus.io/l/o1", ownerEmail: "leak@x.y", sellerId: "s1",
};

describe("sanitizePlanSearchRequest", () => {
  it("keeps the contract's fields", () => {
    const r = sanitizePlanSearchRequest({
      ...FIT, beds: { min: 3, max: 4 }, baths: { min: 2 }, stories: [1], heatedSqFt: { min: 1400, max: 2600 },
      sort: "best_fit", limit: 12, cursor: "abc",
    });
    expect(r).toEqual({
      ok: true,
      request: {
        fit: { maxWidthFt: 94, maxDepthFt: 45, allowMirror: true }, beds: { min: 3, max: 4 }, baths: { min: 2 },
        stories: [1], heatedSqFt: { min: 1400, max: 2600 }, sort: "best_fit", limit: 12, cursor: "abc",
      },
    });
  });

  it("strips unknown fields and any parcel, address or owner-like key, at every level", () => {
    const r = sanitizePlanSearchRequest({
      ...FIT,
      parcelId: "48053:1", parcel_node_id: "x", address: "1 Main St", situsAddress: "x", owner: "Jane", ownerName: "Jane",
      apn: "R1", lat: 30.1, lng: -98.2, userId: "u1", email: "a@b.c",
      beds: { min: 3, owner: "x", address: "y" },
      nested: { parcelId: "z" },
    } as never);
    expect(r.ok).toBe(true);
    const text = JSON.stringify(r);
    for (const bad of ["parcel", "address", "owner", "situs", "apn", "lat", "lng", "user", "email", "nested", "48053", "Jane", "Main"]) {
      expect(text.toLowerCase()).not.toContain(bad.toLowerCase());
    }
  });

  it("FALSIFIER: a parcel key inside fit is dropped too", () => {
    const r = sanitizePlanSearchRequest({ fit: { maxWidthFt: 90, maxDepthFt: 40, parcelId: "p" } });
    expect(r).toEqual({ ok: true, request: { fit: { maxWidthFt: 90, maxDepthFt: 40 } } });
  });

  it("clamps stories to 1 / 1.5 / 2 / 3, drops bad sorts, clamps limit", () => {
    const r = sanitizePlanSearchRequest({ ...FIT, stories: [1, 4, 2, 2, "3"], sort: "price", limit: 99 });
    expect(r.ok && r.request).toMatchObject({ stories: [1, 2], limit: 24 });
    expect(r.ok && r.request.sort).toBeUndefined();
  });

  it("beds are whole numbers 0..12 and baths 0..12 (FALSIFIER: 14, -2, 3.6, NaN)", () => {
    const r = sanitizePlanSearchRequest({ ...FIT, beds: { min: -2, max: 14 }, baths: { min: 1.5, max: 20 } });
    expect(r.ok && r.request.beds).toEqual({ min: 0, max: 12 });
    expect(r.ok && r.request.baths).toEqual({ min: 1.5, max: 12 });
    const w = sanitizePlanSearchRequest({ ...FIT, beds: { min: 3.6, max: Number.NaN } });
    expect(w.ok && w.request.beds).toEqual({ min: 4 });
  });

  it("the store refuses limits outside 1..24, so they are clamped before the call (FALSIFIER: 0, 25, 1000, NaN)", () => {
    for (const [given, sent] of [[0, 1], [-3, 1], [25, 24], [1000, 24], [12, 12]] as const) {
      const r = sanitizePlanSearchRequest({ ...FIT, limit: given });
      expect(r.ok && r.request.limit).toBe(sent);
    }
    const n = sanitizePlanSearchRequest({ ...FIT, limit: Number.NaN });
    expect(n.ok && "limit" in n.request).toBe(false);
  });

  it("only contract keys leave, and none is undefined (unknown_field refuses the rest)", () => {
    const r = sanitizePlanSearchRequest({ ...FIT, sort: undefined, cursor: undefined, limit: undefined, stories: undefined, x: 1, __proto__: { y: 2 } } as never);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const allowed = new Set(["fit", "beds", "baths", "stories", "heatedSqFt", "sort", "limit", "cursor"]);
    for (const [k, v] of Object.entries(r.request)) {
      expect(allowed.has(k)).toBe(true);
      expect(v).not.toBeUndefined();
    }
    expect(Object.keys(r.request.fit).every((k) => ["maxWidthFt", "maxDepthFt", "allowMirror"].includes(k))).toBe(true);
  });

  it("feet must be > 0", () => {
    expect(sanitizePlanSearchRequest({ fit: { maxWidthFt: 0, maxDepthFt: 40 } })).toEqual({ ok: false, error: "fit_invalid" });
    expect(sanitizePlanSearchRequest({ fit: { maxWidthFt: 90, maxDepthFt: "40" } })).toEqual({ ok: false, error: "fit_invalid" });
    expect(sanitizePlanSearchRequest({})).toEqual({ ok: false, error: "fit_required" });
    expect(sanitizePlanSearchRequest(null)).toEqual({ ok: false, error: "fit_required" });
  });
});

describe("response whitelist, redirects, codes, logging", () => {
  it("passes only the contract fields of a success (FALSIFIER: unknown store fields are dropped at every level)", async () => {
    const a = await searchPlansViaStore(FIT, {
      env,
      fetchImpl: reply(200, { totalFit: 1, totalPlansInStore: 5, plans: [listing], nextCursor: null, debug: { sql: "select" }, internalNote: "x" }),
    });
    expect(a.status).toBe(200);
    expect(Object.keys(a.body).sort()).toEqual(["nextCursor", "ok", "plans", "totalFit", "totalPlansInStore"]);
    const text = JSON.stringify(a.body);
    for (const bad of ["leak@x.y", "sellerId", "internal", "secretNote", "x@y.z", "extra", "debug", "select"]) expect(text).not.toContain(bad);
    const p = (a.body.plans as Array<Record<string, any>>)[0];
    expect(p.designer).toEqual({ id: "d_ab", name: null });
    expect(p.previewUrl).toBeNull();
    expect(p.plan.garage).toEqual({ bays: 2, side: "right", entry: "side-entry" });
    expect(p.fit).toEqual({ spareWidthFt: 38, spareDepthFt: 3, method: "bounding_box" });
  });

  it("a listing missing its plan or fit is dropped, not passed raw", async () => {
    const a = await searchPlansViaStore(FIT, { env, fetchImpl: reply(200, { totalFit: 2, plans: [{ offerId: "x", title: "t" }, listing] }) });
    expect((a.body.plans as unknown[]).length).toBe(1);
  });

  it("the fetch does not follow redirects (the bearer must not travel)", async () => {
    const f = vi.fn(reply(200, storeOk));
    await searchPlansViaStore(FIT, { env, fetchImpl: f as never });
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("error");
  });

  it("FALSIFIER: prototype-chain names are not store codes (hasOwn lookup)", async () => {
    for (const code of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(await searchPlansViaStore(FIT, { env, fetchImpl: reply(400, { ok: false, error: code }) })).toEqual(NOT_AVAILABLE);
    }
  });

  it("logs only a status or reason word, never the token or the body", async () => {
    const seen: string[] = [];
    const logFailure = (w: string) => seen.push(w);
    await searchPlansViaStore(FIT, { env, logFailure, fetchImpl: reply(500, { ok: false, error: "boom", message: `token ${TOKEN}` }) });
    await searchPlansViaStore(FIT, { env, logFailure, fetchImpl: (async () => { throw new Error(`down ${TOKEN}`); }) as unknown as typeof fetch });
    await searchPlansViaStore(FIT, { env, logFailure, fetchImpl: reply(503, { ok: false, error: "search_unconfigured", message: TOKEN }) });
    expect(seen).toEqual(["store status 500", "fetch failed", "store status 503"]);
    expect(seen.join(" ")).not.toContain(TOKEN);
  });
});

describe("resolvePlanStoreToken", () => {
  it("reads NAEVUS_B1_APP_KEY, trimmed", () => {
    expect(resolvePlanStoreToken({ NAEVUS_B1_APP_KEY: " t1 " })).toBe("t1");
  });
  it("FALSIFIER: nothing set, or blank, is null", () => {
    expect(resolvePlanStoreToken({})).toBeNull();
    expect(resolvePlanStoreToken({ NAEVUS_B1_APP_KEY: "  " })).toBeNull();
  });
  it("FALSIFIER: the old env names are ignored", () => {
    expect(resolvePlanStoreToken({ SMART_FILES_SERVICE_TOKEN: "old" })).toBeNull();
    // Retired with the private route (smart-files #968): set alone, it never reaches the store.
    expect(resolvePlanStoreToken({ SMART_FILES_PLAN_SEARCH_TOKEN: "old" })).toBeNull();
    const named = JSON.stringify([{ name: "smartsite", token: "s" }]);
    expect(resolvePlanStoreToken({ SMART_FILES_SERVICE_TOKENS: named, SMART_FILES_PLAN_TOKEN_NAME: "smartsite" })).toBeNull();
  });
});

describe("searchPlansViaStore", () => {
  it("sends the bearer token to the store and returns the store's answer; the token is not in the response", async () => {
    const f = vi.fn(reply(200, storeOk));
    const a = await searchPlansViaStore({ ...FIT, parcelId: "p" }, { env, fetchImpl: f as never });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ ok: true, totalFit: 1 });
    expect(JSON.stringify(a)).not.toContain(TOKEN);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(PLAN_STORE_URL);
    expect(PLAN_STORE_URL).toBe("https://naevus.io/v1/plans/search");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(url).not.toContain("parcel");
    expect(Object.fromEntries(u.searchParams)).toEqual({ max_width_ft: "94", max_depth_ft: "45", allow_mirror: "true" });
  });

  it("FALSIFIER: an upstream body that echoes the token is not passed through as an error message", async () => {
    const a = await searchPlansViaStore(FIT, {
      env,
      fetchImpl: reply(400, { ok: false, error: "unknown_field", message: `bad token ${TOKEN}` }),
    });
    expect(a.status).toBe(400);
    expect(a.body.error).toBe("unknown_field");
    expect(JSON.stringify(a)).not.toContain(TOKEN);
  });

  it("no token configured is not-available, never an error, and the store is not called", async () => {
    const f = vi.fn(reply(200, storeOk));
    const a = await searchPlansViaStore(FIT, { env: {}, fetchImpl: f as never });
    expect(a).toEqual(NOT_AVAILABLE);
    expect(f).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 405, 429, 500, 502, 503])("store HTTP %i is not-available", async (s) => {
    expect(await searchPlansViaStore(FIT, { env, fetchImpl: reply(s, { ok: false, error: "x" }) })).toEqual(NOT_AVAILABLE);
  });

  it("only the old SMART_FILES_SERVICE_TOKEN set: not-available, and the store is not called", async () => {
    const f = vi.fn(reply(200, storeOk));
    const a = await searchPlansViaStore(FIT, { env: { SMART_FILES_SERVICE_TOKEN: TOKEN }, fetchImpl: f as never });
    expect(a).toEqual(NOT_AVAILABLE);
    expect(f).not.toHaveBeenCalled();
  });

  it("store 503 search_unconfigured is not-available, same as no token", async () => {
    const a = await searchPlansViaStore(FIT, { env, fetchImpl: reply(503, { ok: false, error: "search_unconfigured", message: `no ${TOKEN}` }) });
    expect(a).toEqual(NOT_AVAILABLE);
    expect(JSON.stringify(a)).not.toContain(TOKEN);
    const b = await searchPlansViaStore(FIT, { env, fetchImpl: reply(200, { ok: false, error: "search_unconfigured" }) });
    expect(b).toEqual(NOT_AVAILABLE);
  });

  it("an unauthorized code, junk body or network failure is not-available", async () => {
    expect(await searchPlansViaStore(FIT, { env, fetchImpl: reply(400, { ok: false, error: "unauthorized" }) })).toEqual(NOT_AVAILABLE);
    expect(await searchPlansViaStore(FIT, { env, fetchImpl: reply(200, { hello: 1 }) })).toEqual(NOT_AVAILABLE);
    const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect(await searchPlansViaStore(FIT, { env, fetchImpl: boom })).toEqual(NOT_AVAILABLE);
  });

  it("times out at the deadline and answers not-available", async () => {
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await searchPlansViaStore(FIT, { env, fetchImpl: hang, timeoutMs: 40 })).toEqual(NOT_AVAILABLE);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it("the store's validation codes pass through as a code with fixed copy", async () => {
    const a = await searchPlansViaStore(FIT, { env, fetchImpl: reply(400, { ok: false, error: "cursor_invalid", message: "secret detail" }) });
    expect(a.status).toBe(400);
    expect(a.body).toEqual({ ok: false, error: "cursor_invalid", message: "That page cursor does not belong to this search." });
  });

  it("a bad fit is answered here with fit_invalid, and the store is not called", async () => {
    const f = vi.fn(reply(200, storeOk));
    const a = await searchPlansViaStore({ fit: { maxWidthFt: -5, maxDepthFt: 40 } }, { env, fetchImpl: f as never });
    expect(a.body.error).toBe("fit_invalid");
    expect(f).not.toHaveBeenCalled();
  });
});

describe("the public route's query (smart-files #968)", () => {
  it("every filter maps 1:1 to a flat param", async () => {
    const f = vi.fn(reply(200, storeOk));
    await searchPlansViaStore(
      { fit: { maxWidthFt: 60, maxDepthFt: 40, allowMirror: false }, beds: { min: 3, max: 4 }, baths: { min: 2 }, heatedSqFt: { max: 2400 }, stories: [1, 1.5], sort: "best_fit", limit: 12, cursor: "c1" },
      { env, fetchImpl: f as never },
    );
    const u = new URL((f.mock.calls[0] as unknown as [string])[0]);
    expect(Object.fromEntries(u.searchParams)).toEqual({
      max_width_ft: "60", max_depth_ft: "40", allow_mirror: "false", beds_min: "3", beds_max: "4", baths_min: "2",
      heated_sqft_max: "2400", stories: "1,1.5", sort: "best_fit", limit: "12", cursor: "c1",
    });
  });
  it("the developer-key refusals are not-available, never shown", async () => {
    for (const error of ["invalid_key", "scope_missing", "revoked"]) {
      expect(await searchPlansViaStore(FIT, { env, fetchImpl: reply(400, { ok: false, error }) })).toEqual(NOT_AVAILABLE);
    }
  });
});
