/**
 * POST /property-explorer/v1/plans/search through the real router: PE auth is
 * required, the token never reaches the browser, no token is not-available.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express, { type NextFunction, type Request, type Response } from "express";

const auth = vi.hoisted(() => ({ signedIn: true }));
vi.mock("../../lib/peEntitlement", () => ({
  requirePeAuthenticated: (_req: Request, res: Response, next: NextFunction) => {
    if (!auth.signedIn) {
      res.status(401).json({ error: "authentication_required" });
      return;
    }
    next();
  },
}));

vi.mock("../../lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import planSearchRouter from "../planSearch";

const TOKEN = "tok_ROUTE_SECRET";
const ENV = "NAEVUS_B1_APP_KEY";
const FIT = { fit: { maxWidthFt: 94, maxDepthFt: 45 } };
const realFetch = globalThis.fetch;
const app = express().use(express.json()).use("/api", planSearchRouter);

beforeEach(() => {
  auth.signedIn = true;
  delete process.env[ENV];
  delete process.env.SMART_FILES_SERVICE_TOKEN;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env[ENV];
  delete process.env.SMART_FILES_SERVICE_TOKEN;
});

describe("plan search route", () => {
  it("requires PE auth, and does not call the store without it", async () => {
    auth.signedIn = false;
    process.env[ENV] = TOKEN;
    const f = vi.fn();
    globalThis.fetch = f as never;
    const r = await request(app).post("/api/property-explorer/v1/plans/search").send(FIT);
    expect(r.status).toBe(401);
    expect(f).not.toHaveBeenCalled();
  });

  it("no token configured: not-available (503, not_available), not an error", async () => {
    const f = vi.fn();
    globalThis.fetch = f as never;
    const r = await request(app).post("/api/property-explorer/v1/plans/search").send(FIT);
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ ok: false, error: "not_available" });
    expect(f).not.toHaveBeenCalled();
  });

  it("only the retired SMART_FILES_SERVICE_TOKEN set: still not-available", async () => {
    process.env.SMART_FILES_SERVICE_TOKEN = TOKEN;
    const f = vi.fn();
    globalThis.fetch = f as never;
    const r = await request(app).post("/api/property-explorer/v1/plans/search").send(FIT);
    expect(r.status).toBe(503);
    expect(f).not.toHaveBeenCalled();
  });

  it("with a token: forwards only whitelisted fields and the token is nowhere in the response", async () => {
    process.env[ENV] = TOKEN;
    const f = vi.fn(async () => new Response(JSON.stringify({ totalFit: 0, totalPlansInStore: 0, plans: [], nextCursor: null }), { status: 200 }));
    globalThis.fetch = f as never;
    const r = await request(app)
      .post("/api/property-explorer/v1/plans/search")
      .send({ ...FIT, parcelId: "48053:9", address: "1 Main", owner: "Jane" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, plans: [] });
    expect(JSON.stringify({ body: r.body, headers: r.headers })).not.toContain(TOKEN);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ max_width_ft: "94", max_depth_ft: "45" });
  });
});
