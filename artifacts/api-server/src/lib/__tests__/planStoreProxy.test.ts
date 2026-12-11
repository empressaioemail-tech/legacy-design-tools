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
const env = { SMART_FILES_PLAN_SEARCH_TOKEN: TOKEN };
const FIT = { fit: { maxWidthFt: 94, maxDepthFt: 45, allowMirror: true } };
const storeOk = { totalFit: 1, totalPlansInStore: 3, plans: [{ offerId: "o1", title: "The Cedar" }], nextCursor: null };

function reply(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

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

  it("feet must be > 0", () => {
    expect(sanitizePlanSearchRequest({ fit: { maxWidthFt: 0, maxDepthFt: 40 } })).toEqual({ ok: false, error: "fit_invalid" });
    expect(sanitizePlanSearchRequest({ fit: { maxWidthFt: 90, maxDepthFt: "40" } })).toEqual({ ok: false, error: "fit_invalid" });
    expect(sanitizePlanSearchRequest({})).toEqual({ ok: false, error: "fit_required" });
    expect(sanitizePlanSearchRequest(null)).toEqual({ ok: false, error: "fit_required" });
  });
});

describe("resolvePlanStoreToken", () => {
  it("reads SMART_FILES_PLAN_SEARCH_TOKEN, trimmed", () => {
    expect(resolvePlanStoreToken({ SMART_FILES_PLAN_SEARCH_TOKEN: " t1 " })).toBe("t1");
  });
  it("FALSIFIER: nothing set, or blank, is null", () => {
    expect(resolvePlanStoreToken({})).toBeNull();
    expect(resolvePlanStoreToken({ SMART_FILES_PLAN_SEARCH_TOKEN: "  " })).toBeNull();
  });
  it("FALSIFIER: the old env names are ignored", () => {
    expect(resolvePlanStoreToken({ SMART_FILES_SERVICE_TOKEN: "old" })).toBeNull();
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
    expect(url).toBe(PLAN_STORE_URL);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(String(init.body)).not.toContain("parcelId");
    expect(JSON.parse(String(init.body))).toEqual({ fit: { maxWidthFt: 94, maxDepthFt: 45, allowMirror: true } });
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

  it.each([401, 403, 404, 405, 500, 502, 503])("store HTTP %i is not-available", async (s) => {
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
