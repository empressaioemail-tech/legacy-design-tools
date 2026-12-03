/**
 * GET /property-explorer/v1/saved-properties: `?view=list` (web list, label only) against the full
 * read (MCP list_my_properties, every row's rails). Route-level, with a mock store and a mock stub
 * reader: no database, no network.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => {
  // @workspace/db opens a pool lazily and refuses to load without a URL; nothing connects in this test.
  process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
  return {
    rows: [] as Array<Record<string, unknown>>,
    readSavedPropertyStubs: vi.fn(),
  };
});

vi.mock("../lib/savedPropertyStubs", () => ({
  readSavedPropertyStubs: mocks.readSavedPropertyStubs,
}));

vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => Promise.resolve(mocks.rows),
  };
  return { ...actual, db: { select: () => chain } };
});

const { default: router } = await import("../routes/propertyExplorer");

function appFor(userId: string) {
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = {
      tenantId: "default",
      requestor: { kind: "user", id: userId },
    };
    next();
  });
  app.use(router);
  return app;
}

describe("saved-properties view=list", () => {
  beforeEach(() => {
    mocks.rows = [
      {
        id: "r1",
        parcelNodeId: "48021:1",
        label: "12 Mesquite Trl, Wimberley, TX 78676",
        snapshot: {},
        crmStatus: null,
        note: null,
        updatedAt: new Date(0),
      },
    ];
    mocks.readSavedPropertyStubs.mockReset();
    mocks.readSavedPropertyStubs.mockResolvedValue([null]);
  });

  it("view=list asks for the lean read (no rails)", async () => {
    const res = await request(appFor("user-a")).get("/property-explorer/v1/saved-properties?view=list");
    expect(res.status).toBe(200);
    expect(mocks.readSavedPropertyStubs).toHaveBeenCalledTimes(1);
    expect(mocks.readSavedPropertyStubs.mock.calls[0]![1]).toEqual({ needRails: false });
    expect(res.body[0].stub.zoning).toBe("unread");
  });

  it("no view param keeps every row's rails", async () => {
    const res = await request(appFor("user-a")).get("/property-explorer/v1/saved-properties");
    expect(res.status).toBe(200);
    expect(mocks.readSavedPropertyStubs.mock.calls[0]![1]).toEqual({ needRails: true });
  });

  it("an unknown view value is the full read, not the lean one", async () => {
    await request(appFor("user-a")).get("/property-explorer/v1/saved-properties?view=other");
    expect(mocks.readSavedPropertyStubs.mock.calls[0]![1]).toEqual({ needRails: true });
  });
});
