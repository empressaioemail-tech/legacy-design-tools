/**
 * Smart Site report push notifications (Dec 6): run registration, the sweep's
 * state transitions, the push fan-out (toggles, pruning, owner only) and the
 * refund-exactly-once guarantee, on a seeded test schema of a LOCAL Postgres.
 * The engine read is injected and `web-push` is mocked (no push service and no
 * engine is ever contacted). The ledger is the real one.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import request, { type Test } from "supertest";
import type { Express } from "express";
import { ctx } from "./test-context";

const sendNotification = vi.fn();
vi.mock("web-push", () => ({
  default: { sendNotification: (...a: unknown[]) => sendNotification(...a) },
}));

vi.mock("@workspace/db", async () => {
  const actual = await vi.importActual<typeof import("@workspace/db")>("@workspace/db");
  return {
    ...actual,
    get db() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.db;
    },
    get pool() {
      if (!ctx.schema) throw new Error("ctx.schema not set");
      return ctx.schema.pool;
    },
  };
});

const { setupRouteTests } = await import("./setup");
const { createPeSessionToken } = await import("../lib/peSessions");
const { sweepReportRuns, judgeRun, pollIntervalMs, engineStatusRequest } = await import(
  "../lib/smartsiteReportRunsSweep"
);
const { reportPushPayload, creditRefFor, MAX_OPEN_RUNS_PER_USER } = await import("../lib/smartsiteReportRuns");
const { sendWatchPushes } = await import("../lib/peWebPush");
const { peUserEntitlements, users } = await import("@workspace/db");
const { DEFAULT_TENANT_ID } = await import("../middlewares/session");
const { payFirstTen } = await import("./creditsFixtures");
const { charge, readState } = await import("@workspace/db/smartsite-credits");

let getApp!: () => Express;
setupRouteTests((g) => {
  getApp = g;
});

const A = "user-rr-a";
const B = "user-rr-b";
const PARCEL = "48021:27303";
const OTHER_PARCEL = "48021:99999";

const asUser = (req: Test, userId = A): Test =>
  req.set("x-audience", "user").set("x-requestor", `user:${userId}`);

async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await ctx.schema!.pool.query(text, params);
  return r.rows as T[];
}

async function seedUser(id: string): Promise<void> {
  await ctx.schema!.db.insert(users).values({ id, displayName: id });
  await ctx.schema!.db.insert(peUserEntitlements).values({ ownerUserId: id, tenantId: DEFAULT_TENANT_ID, accessTier: "free" });
}

async function seedDevice(
  owner: string,
  endpoint: string,
  prefs: { reports?: boolean; watching?: boolean } = {},
): Promise<void> {
  await q(
    `INSERT INTO pe_push_subscriptions (owner_user_id, endpoint, keys, notify_reports, notify_watching)
     VALUES ($1, $2, '{"p256dh":"k","auth":"a"}'::jsonb, $3, $4)`,
    [owner, endpoint, prefs.reports ?? true, prefs.watching ?? true],
  );
}

function configurePush(): void {
  process.env["WEB_PUSH_VAPID_PUBLIC_KEY"] = "BPublicKeyForTestsOnly";
  process.env["WEB_PUSH_VAPID_PRIVATE_KEY"] = "privateKeyForTestsOnly";
  process.env["WEB_PUSH_SUBJECT"] = "mailto:test@example.com";
}

type RunRow = {
  run_id: string;
  owner_user_id: string;
  kind: string;
  state: string;
  error_class: string | null;
  credits_returned: boolean;
  poll_failures: number;
  notified_at: Date | null;
  seen_at: Date | null;
  last_polled_at: Date | null;
  credit_ref: string | null;
};
const runs = () => q<RunRow>("SELECT * FROM smartsite_report_runs ORDER BY created_at, run_id");
const onlyRun = async (): Promise<RunRow> => {
  const r = await runs();
  expect(r).toHaveLength(1);
  return r[0]!;
};

const register = (body: Record<string, unknown>, userId = A) =>
  asUser(request(getApp()).post("/api/property-explorer/v1/report-runs").send(body), userId);

const engine = (body: unknown, status = 200) => async () => ({ status, body });

/** Seconds after the real clock: the sweep's `now` for time travel. */
const at = (ms: number) => new Date(Date.now() + ms);

function pushedEndpoints(): string[] {
  return sendNotification.mock.calls.map((c) => (c[0] as { endpoint: string }).endpoint);
}
function pushedPayloads(): Array<Record<string, unknown> & { data: Record<string, unknown> }> {
  return sendNotification.mock.calls.map((c) => JSON.parse(String(c[1])));
}

beforeEach(async () => {
  sendNotification.mockReset();
  sendNotification.mockResolvedValue({ statusCode: 201 });
  configurePush();
  await seedUser(A);
  await seedUser(B);
});

describe("registering a run", () => {
  it("records it under the signed-in user, builds the ledger ref, and is idempotent per job", async () => {
    const first = await register({
      kind: "feasibility",
      parcelNodeId: PARCEL,
      jobRef: "job-1",
      address: "512 City Park Rd, Bastrop, TX 78602",
      creditRunId: "web-123",
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ state: "queued" });
    const row = (await q<RunRow & { address_label: string; job_ref: string; parcel_node_id: string }>(
      "SELECT * FROM smartsite_report_runs",
    ))[0]!;
    expect(row).toMatchObject({
      owner_user_id: A,
      kind: "feasibility",
      parcel_node_id: PARCEL,
      address_label: "512 City Park Rd",
      job_ref: "job-1",
      credit_ref: `feasibility_study:${PARCEL}:web-123`,
      state: "queued",
    });

    // The same job again (a retry, or Run tapped twice): one run, same id, first charge kept.
    const again = await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "job-1" });
    expect(again.status).toBe(200);
    expect(again.body.runId).toBe(first.body.runId);
    expect(await runs()).toHaveLength(1);
    expect((await onlyRun()).credit_ref).toBe(`feasibility_study:${PARCEL}:web-123`);

    // Another job is another run.
    await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "job-2" });
    expect(await runs()).toHaveLength(2);
  });

  it("refuses an anonymous caller, a bad parcel, an unknown kind and extra fields", async () => {
    const anon = await request(getApp()).post("/api/property-explorer/v1/report-runs").send({ kind: "flood", parcelNodeId: PARCEL });
    expect([401, 403]).toContain(anon.status);
    expect((await register({ kind: "flood", parcelNodeId: "not-a-parcel" })).status).toBe(400);
    expect((await register({ kind: "dossier", parcelNodeId: PARCEL })).status).toBe(400);
    expect((await register({ kind: "flood", parcelNodeId: PARCEL, ownerUserId: B })).status).toBe(400);
    expect(await runs()).toHaveLength(0);
  });

  it("accepts all four kinds and bounds the open runs per person", async () => {
    for (const kind of ["feasibility", "flood", "siteplan", "terrain"]) {
      expect((await register({ kind, parcelNodeId: PARCEL, jobRef: `j-${kind}` })).status).toBe(201);
    }
    for (let i = 4; i < MAX_OPEN_RUNS_PER_USER; i++) {
      expect((await register({ kind: "flood", parcelNodeId: `48021:${1000 + i}`, jobRef: `j${i}` })).status).toBe(201);
    }
    const over = await register({ kind: "flood", parcelNodeId: OTHER_PARCEL, jobRef: "one-too-many" });
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("too_many_open_runs");
    // Another person is unaffected.
    expect((await register({ kind: "flood", parcelNodeId: OTHER_PARCEL, jobRef: "b1" }, B)).status).toBe(201);
  });

  it("a run with no job reference starts over once the earlier one has settled", async () => {
    const r1 = await register({ kind: "siteplan", parcelNodeId: PARCEL });
    await q("UPDATE smartsite_report_runs SET state = 'ready', completed_at = now(), notified_at = now()");
    const r2 = await register({ kind: "siteplan", parcelNodeId: PARCEL, creditRunId: "web-9" });
    expect(r2.body.runId).toBe(r1.body.runId);
    const row = await onlyRun();
    expect(row.state).toBe("queued");
    expect(row.notified_at).toBeNull();
    expect(row.credit_ref).toBe(`site_plan:${PARCEL}:web-9`);
  });
});

describe("seen", () => {
  it("only the owner can mark a run seen; anyone else gets the same 404 as a missing run", async () => {
    const r = await register({ kind: "flood", parcelNodeId: PARCEL, jobRef: "j" });
    const runId = r.body.runId as string;
    const other = await asUser(request(getApp()).post(`/api/property-explorer/v1/report-runs/${runId}/seen`), B);
    expect(other.status).toBe(404);
    expect((await onlyRun()).seen_at).toBeNull();
    const missing = await asUser(
      request(getApp()).post("/api/property-explorer/v1/report-runs/00000000-0000-4000-8000-000000000000/seen"),
      A,
    );
    expect(missing.status).toBe(404);
    const mine = await asUser(request(getApp()).post(`/api/property-explorer/v1/report-runs/${runId}/seen`), A);
    expect(mine.status).toBe(200);
    expect((await onlyRun()).seen_at).not.toBeNull();
    expect((await asUser(request(getApp()).post("/api/property-explorer/v1/report-runs/nope/seen"), A)).status).toBe(400);
  });
});

describe("seen by report", () => {
  it("marks the owner's recent runs for that report seen, and nobody else's", async () => {
    await register({ kind: "flood", parcelNodeId: PARCEL, jobRef: "j1" });
    await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "j2" });
    await register({ kind: "flood", parcelNodeId: PARCEL, jobRef: "jb" }, B);
    const mine = await asUser(
      request(getApp()).post("/api/property-explorer/v1/report-runs/seen").send({ kind: "flood", parcelNodeId: PARCEL }),
      A,
    );
    expect(mine.body).toEqual({ ok: true, updated: 1 });
    const rows = await q<{ owner_user_id: string; kind: string; seen_at: Date | null }>(
      "SELECT owner_user_id, kind, seen_at FROM smartsite_report_runs ORDER BY owner_user_id, kind",
    );
    expect(rows.map((r) => [r.owner_user_id, r.kind, r.seen_at !== null])).toEqual([
      [A, "feasibility", false],
      [A, "flood", true],
      [B, "flood", false],
    ]);
    const bad = await asUser(request(getApp()).post("/api/property-explorer/v1/report-runs/seen").send({ kind: "x", parcelNodeId: PARCEL }), A);
    expect(bad.status).toBe(400);
  });
});

describe("reading the engine (pure)", () => {
  const feas = { kind: "feasibility" as const, jobRef: "job-1" };
  it("ready, failed, queued/running, never-requested", () => {
    expect(judgeRun(feas, { status: 200, body: { state: "ready", jobRef: "job-1" } })).toEqual({ kind: "ready" });
    expect(judgeRun(feas, { status: 200, body: { state: "failed", jobRef: "job-1", errorClass: "render_timeout" } })).toEqual({
      kind: "failed",
      errorClass: "render_timeout",
    });
    expect(judgeRun(feas, { status: 200, body: { state: "failed", jobRef: "job-1" } })).toEqual({ kind: "failed", errorClass: "failed" });
    expect(judgeRun(feas, { status: 200, body: { state: "running", jobRef: "job-1" } })).toEqual({ kind: "waiting", engineState: "running" });
    expect(judgeRun(feas, { status: 200, body: { state: "queued" } })).toEqual({ kind: "waiting", engineState: "queued" });
    expect(judgeRun(feas, { status: 200, body: { state: "never-requested" } })).toEqual({ kind: "waiting", engineState: "other" });
    expect(judgeRun(feas, { status: 200, body: { state: "stale" } })).toEqual({ kind: "waiting", engineState: "other" });
  });
  it("a read that is not a clean answer is an error, never a failure (no refund on a bad read)", () => {
    for (const status of [0, 401, 403, 404, 429, 500, 502, 503]) {
      expect(judgeRun(feas, { status, body: { state: "failed" } })).toEqual({ kind: "error" });
    }
    expect(judgeRun(feas, { status: 200, body: null })).toEqual({ kind: "waiting", engineState: "other" });
  });
  it("a newer job for the parcel: done when it is ready, never failed because it failed", () => {
    expect(judgeRun(feas, { status: 200, body: { state: "ready", jobRef: "job-2" } })).toEqual({ kind: "ready" });
    expect(judgeRun(feas, { status: 200, body: { state: "failed", jobRef: "job-2" } })).toEqual({ kind: "waiting", engineState: "other" });
    expect(judgeRun(feas, { status: 200, body: { state: "running", jobRef: "job-2" } })).toEqual({ kind: "waiting", engineState: "running" });
  });
  it("terrain has no job: on file is ready, 404 is still going", () => {
    const t = { kind: "terrain" as const, jobRef: "" };
    expect(judgeRun(t, { status: 200, body: { atom: {} } })).toEqual({ kind: "ready" });
    expect(judgeRun(t, { status: 404, body: { error: "not_found" } })).toEqual({ kind: "waiting", engineState: "other" });
    expect(judgeRun(t, { status: 500, body: null })).toEqual({ kind: "error" });
  });
  it("polls every 10 s early, 15 s later, and backs off per failed read up to 60 s", () => {
    expect(pollIntervalMs(5_000, 0)).toBe(10_000);
    expect(pollIntervalMs(4 * 60_000, 0)).toBe(15_000);
    expect(pollIntervalMs(5_000, 1)).toBe(20_000);
    expect(pollIntervalMs(5_000, 2)).toBe(40_000);
    expect(pollIntervalMs(5_000, 3)).toBe(60_000);
    expect(pollIntervalMs(5_000, 99)).toBe(60_000);
  });
  it("reads each report from its own engine status route with that report's gate package", () => {
    expect(engineStatusRequest("feasibility", PARCEL)).toMatchObject({
      path: `/v1/property-nodes/${encodeURIComponent(PARCEL)}/feasibility-export`,
      headers: { "x-hauska-package-id": "feasibility-export", "x-hauska-product": "cortex" },
    });
    expect(engineStatusRequest("flood", PARCEL).path).toMatch(/\/flood-drainage$/);
    expect(engineStatusRequest("flood", PARCEL).headers["x-hauska-package-id"]).toBe("flood-drainage-report");
    expect(engineStatusRequest("siteplan", PARCEL).path).toMatch(/\/site-plan-export$/);
    expect(engineStatusRequest("terrain", PARCEL).path).toMatch(/\/terrain-export$/);
  });
});

describe("the sweep: state transitions", () => {
  const sweep = (over: Partial<Parameters<typeof sweepReportRuns>[0]> = {}) =>
    sweepReportRuns({ db: ctx.schema!.db, pool: ctx.schema!.pool, ...over });

  async function open(kind = "feasibility", extra: Record<string, unknown> = {}) {
    const r = await register({ kind, parcelNodeId: PARCEL, jobRef: "job-1", address: "512 City Park Rd, Bastrop, TX", ...extra });
    expect(r.status).toBe(201);
    return r.body.runId as string;
  }

  it("still running: stays open, is stamped as looked at, nothing is pushed", async () => {
    await seedDevice(A, "https://push.test/a1");
    await open();
    const out = await sweep({ readEngine: engine({ state: "running", jobRef: "job-1" }) });
    expect(out).toMatchObject({ acquired: true, polled: 1, ready: 0, failed: 0, pushed: 0 });
    const row = await onlyRun();
    expect(row.state).toBe("running");
    expect(row.last_polled_at).not.toBeNull();
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("backs off: a run just looked at is not read again until its interval has passed", async () => {
    await open();
    const read = vi.fn(engine({ state: "running", jobRef: "job-1" }));
    await sweep({ readEngine: read });
    await sweep({ readEngine: read, now: at(4_000) });
    expect(read).toHaveBeenCalledTimes(1);
    await sweep({ readEngine: read, now: at(11_000) });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("a failed engine read counts up and slows the next look; the run is not failed or refunded", async () => {
    await open();
    await sweep({ readEngine: engine({ error: "boom" }, 503) });
    expect((await onlyRun()).poll_failures).toBe(1);
    const read = vi.fn(engine({ error: "boom" }, 503));
    await sweep({ readEngine: read, now: at(12_000) }); // 20 s needed after one failure
    expect(read).not.toHaveBeenCalled();
    await sweep({ readEngine: read, now: at(21_000) });
    expect(read).toHaveBeenCalledTimes(1);
    const row = await onlyRun();
    expect(row.poll_failures).toBe(2);
    expect(row.state).toBe("queued");
    // A read that throws is the same as a bad read.
    await sweep({
      readEngine: async () => {
        throw new Error("network");
      },
      now: at(70_000),
    });
    expect((await onlyRun()).poll_failures).toBe(3);
  });

  it("a tick with engine read errors is logged as a warning, never silently", async () => {
    await open();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const out = await sweep({ readEngine: engine({ error: "unauthorized" }, 401), logger: logger as never });
    expect(out.readErrors).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ readErrors: 1 }),
      "report runs sweep: engine read errors",
    );
  });

  it("ready: settles, then pushes once to every device of the owner after the seen grace", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    await seedDevice(A, "https://push.test/a-laptop");
    await open();
    const first = await sweep({ readEngine: engine({ state: "ready", jobRef: "job-1" }) });
    expect(first.ready).toBe(1);
    expect(first.pushed).toBe(0); // inside the grace: the app may still say "seen"
    const settled = await onlyRun();
    expect(settled.state).toBe("ready");
    expect(sendNotification).not.toHaveBeenCalled();

    const second = await sweep({ readEngine: engine({ state: "ready" }), now: at(6_000) });
    expect(second.pushed).toBe(1);
    expect(pushedEndpoints().sort()).toEqual(["https://push.test/a-laptop", "https://push.test/a-phone"]);
    const payload = pushedPayloads()[0]!;
    expect(payload).toMatchObject({
      title: "Feasibility ready",
      body: "512 City Park Rd",
      tag: `ss-report-feasibility-${PARCEL}`,
      data: {
        url: `/map?parcel=${encodeURIComponent(PARCEL)}&report=feasibility`,
        parcelNodeId: PARCEL,
        reportKind: "feasibility",
        outcome: "ready",
      },
    });
    // High urgency and a one hour TTL ride on the send.
    expect(sendNotification.mock.calls[0]![2]).toMatchObject({ TTL: 3600, urgency: "high" });
    expect((await onlyRun()).notified_at).not.toBeNull();

    // A later tick never pushes the same run again.
    await sweep({ readEngine: engine({ state: "ready" }), now: at(30_000) });
    expect(sendNotification).toHaveBeenCalledTimes(2);
  });

  it("the app showing the result (seen) cancels the push", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    const runId = await open();
    await sweep({ readEngine: engine({ state: "ready", jobRef: "job-1" }) });
    await asUser(request(getApp()).post(`/api/property-explorer/v1/report-runs/${runId}/seen`), A).expect(200);
    const out = await sweep({ readEngine: engine({ state: "ready" }), now: at(6_000) });
    expect(out).toMatchObject({ pushed: 0, skippedSeen: 1 });
    expect(sendNotification).not.toHaveBeenCalled();
    expect((await onlyRun()).notified_at).not.toBeNull();
  });

  it("past the max age: abandoned with the check-the-report words, once the engine said it was still going", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    await open();
    const read = vi.fn(engine({ state: "running", jobRef: "job-1" }));
    await sweep({ readEngine: read });
    const out = await sweep({ readEngine: read, now: at(13 * 60_000) });
    expect(out.abandoned).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    const row = await onlyRun();
    expect(row).toMatchObject({ state: "abandoned", error_class: "max_age" });
    await sweep({ readEngine: read, now: at(13 * 60_000 + 6_000) });
    expect(pushedPayloads()[0]).toMatchObject({
      title: "Feasibility: check the report",
      body: "Still working on 512 City Park Rd, or it didn't finish. Check the report.",
      data: { outcome: "abandoned" },
    });
  });

  it("a run that settles to ready is not abandoned later, and a settled run is never polled again", async () => {
    await open();
    await sweep({ readEngine: engine({ state: "ready", jobRef: "job-1" }) });
    const read = vi.fn(engine({ state: "failed", jobRef: "job-1" }));
    await sweep({ readEngine: read, now: at(20 * 60_000) });
    expect(read).not.toHaveBeenCalled();
    expect((await onlyRun()).state).toBe("ready");
  });

  it("every report kind reads through the injected engine seam with its parcel", async () => {
    for (const kind of ["feasibility", "flood", "siteplan", "terrain"]) await open(kind, { jobRef: `j-${kind}` });
    const seen: string[] = [];
    await sweep({
      readEngine: async (r) => {
        seen.push(`${r.kind}:${r.parcelNodeId}`);
        return { status: 200, body: { state: "running" } };
      },
    });
    expect(seen.sort()).toEqual([
      `feasibility:${PARCEL}`,
      `flood:${PARCEL}`,
      `siteplan:${PARCEL}`,
      `terrain:${PARCEL}`,
    ]);
  });
});

describe("push fan-out", () => {
  const sweep = (over: Partial<Parameters<typeof sweepReportRuns>[0]> = {}) =>
    sweepReportRuns({ db: ctx.schema!.db, pool: ctx.schema!.pool, ...over });

  async function settleReady(userId = A, kind = "flood") {
    await register({ kind, parcelNodeId: PARCEL, jobRef: "j", address: "1 Main St" }, userId);
    await sweep({ readEngine: engine({ state: "ready", jobRef: "j" }) });
    return sweep({ readEngine: engine({ state: "ready" }), now: at(6_000) });
  }

  it("respects the per-device Report ready toggle, and the toggles are independent", async () => {
    await seedDevice(A, "https://push.test/on");
    await seedDevice(A, "https://push.test/reports-off", { reports: false });
    await seedDevice(A, "https://push.test/watching-off", { watching: false });
    await settleReady();
    expect(pushedEndpoints().sort()).toEqual(["https://push.test/on", "https://push.test/watching-off"]);

    // The same devices for a Watching change: the reports-off device still gets it, watching-off does not.
    sendNotification.mockClear();
    await sendWatchPushes([
      { id: "c1", userId: A, parcelNodeId: PARCEL, address: "1 Main St", kind: "flood_map", title: "FEMA flood map change" },
    ]);
    expect(pushedEndpoints().sort()).toEqual(["https://push.test/on", "https://push.test/reports-off"]);
  });

  it("with every device's toggle off nothing is sent and the run is still marked told", async () => {
    await seedDevice(A, "https://push.test/off", { reports: false });
    await settleReady();
    expect(sendNotification).not.toHaveBeenCalled();
    expect((await onlyRun()).notified_at).not.toBeNull();
  });

  it("an expired subscription (410) or unknown one (404) is pruned; the other devices still get it", async () => {
    await seedDevice(A, "https://push.test/gone");
    await seedDevice(A, "https://push.test/unknown");
    await seedDevice(A, "https://push.test/flaky");
    await seedDevice(A, "https://push.test/ok");
    sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith("/gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (sub.endpoint.endsWith("/unknown")) throw Object.assign(new Error("nf"), { statusCode: 404 });
      if (sub.endpoint.endsWith("/flaky")) throw Object.assign(new Error("busy"), { statusCode: 503 });
      return { statusCode: 201 };
    });
    await settleReady();
    const left = await q<{ endpoint: string; failures: number }>(
      "SELECT endpoint, failures FROM pe_push_subscriptions ORDER BY endpoint",
    );
    expect(left).toEqual([
      { endpoint: "https://push.test/flaky", failures: 1 }, // kept, counted
      { endpoint: "https://push.test/ok", failures: 0 },
    ]);
  });

  it("a non-owner never receives it, whatever devices they hold", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    await seedDevice(B, "https://push.test/b-phone");
    await seedDevice(B, "https://push.test/b-laptop");
    await settleReady(A);
    expect(pushedEndpoints()).toEqual(["https://push.test/a-phone"]);
    // And B's run goes only to B.
    sendNotification.mockClear();
    await q("DELETE FROM smartsite_report_runs");
    await settleReady(B, "siteplan");
    expect(pushedEndpoints().sort()).toEqual(["https://push.test/b-laptop", "https://push.test/b-phone"]);
  });

  it("push not configured: the run still settles, nothing is sent", async () => {
    delete process.env["WEB_PUSH_VAPID_PUBLIC_KEY"];
    await seedDevice(A, "https://push.test/a-phone");
    await settleReady();
    expect(sendNotification).not.toHaveBeenCalled();
    expect((await onlyRun()).state).toBe("ready");
  });

  it("the payload carries its own title, body and deep link for every report kind and outcome", () => {
    const base = { runId: "r1", parcelNodeId: PARCEL, addressLabel: "512 City Park Rd", creditsReturned: true };
    expect(reportPushPayload({ ...base, kind: "siteplan" }, "ready").title).toBe("Site plan ready");
    expect(reportPushPayload({ ...base, kind: "flood" }, "ready").title).toBe("Flood and drainage ready");
    expect(reportPushPayload({ ...base, kind: "terrain" }, "ready").title).toBe("Terrain ready");
    const failed = reportPushPayload({ ...base, kind: "feasibility" }, "failed");
    expect(failed).toMatchObject({
      title: "Feasibility didn't finish",
      body: "512 City Park Rd. Credits returned. Tap to try again.",
    });
    // "Credits returned" only when it is true.
    const noRefund = reportPushPayload({ ...base, kind: "feasibility", creditsReturned: false }, "failed");
    expect(noRefund.body).toBe("512 City Park Rd. Tap to try again.");
    // Falls back to the parcel id, never to anything about a person.
    expect(reportPushPayload({ ...base, kind: "flood", addressLabel: null }, "ready").body).toBe(`Parcel ${PARCEL}`);
    expect(JSON.stringify(failed)).not.toMatch(/owner|user-rr/i);
  });
});

describe("refund on failure, exactly once", () => {
  const sweep = (over: Partial<Parameters<typeof sweepReportRuns>[0]> = {}) =>
    sweepReportRuns({ db: ctx.schema!.db, pool: ctx.schema!.pool, ...over });

  const REF = creditRefFor("feasibility", PARCEL, "web-77");
  async function chargedRun() {
    await payFirstTen(ctx.schema!.pool, A);
    const r = await charge(ctx.schema!.pool, { owner: A, action: "feasibility_study", parcelNodeId: PARCEL, ref: REF });
    expect(r.ok).toBe(true);
    const reg = await register({
      kind: "feasibility",
      parcelNodeId: PARCEL,
      jobRef: "job-1",
      address: "512 City Park Rd, Bastrop",
      creditRunId: "web-77",
    });
    expect(reg.status).toBe(201);
  }
  const ledger = async () =>
    q<{ kind: string; delta_credits: string }>(
      "SELECT kind, delta_credits FROM smartsite_credit_ledger WHERE ref = $1 ORDER BY created_at, kind",
      [REF],
    );
  const balance = async () => (await readState(ctx.schema!.pool, A)).balance;

  it("the sweep reverses the spend once and the push says Credits returned", async () => {
    await chargedRun();
    const before = await balance();
    await seedDevice(A, "https://push.test/a-phone");
    const out = await sweep({ readEngine: engine({ state: "failed", jobRef: "job-1", errorClass: "render_timeout" }) });
    expect(out).toMatchObject({ failed: 1, creditsReturned: 1 });
    expect(await balance()).toBe(before + 1000);
    expect((await ledger()).map((l) => l.kind).sort()).toEqual(["reversal", "spend"]);
    expect((await onlyRun()).credits_returned).toBe(true);

    await sweep({ readEngine: engine({ state: "failed" }), now: at(6_000) });
    expect(pushedPayloads()[0]).toMatchObject({
      title: "Feasibility didn't finish",
      body: "512 City Park Rd. Credits returned. Tap to try again.",
      data: { outcome: "failed", reportKind: "feasibility" },
    });
  });

  it("client fallback first, then the sweep: one reversal, balance restored once, the words are still true", async () => {
    await chargedRun();
    const before = await balance();
    await seedDevice(A, "https://push.test/a-phone");
    // The browser's own fallback (the BFF's POST /credits/reverse).
    const client = await asUser(
      request(getApp()).post("/api/property-explorer/v1/credits/reverse").send({ action: "feasibility_study", parcelNodeId: PARCEL, runId: "web-77" }),
    );
    expect(client.body.reversed).toBe(true);
    const out = await sweep({ readEngine: engine({ state: "failed", jobRef: "job-1" }) });
    expect(out.failed).toBe(1);
    expect(out.creditsReturned).toBe(0); // this call wrote nothing
    expect(await balance()).toBe(before + 1000);
    expect((await ledger()).filter((l) => l.kind === "reversal")).toHaveLength(1);
    expect((await onlyRun()).credits_returned).toBe(true);
  });

  it("sweep first, then the client fallback: still one reversal", async () => {
    await chargedRun();
    const before = await balance();
    await sweep({ readEngine: engine({ state: "failed", jobRef: "job-1" }) });
    const client = await asUser(
      request(getApp()).post("/api/property-explorer/v1/credits/reverse").send({ action: "feasibility_study", parcelNodeId: PARCEL, runId: "web-77" }),
    );
    expect(client.body.reversed).toBe(false);
    expect(await balance()).toBe(before + 1000);
    expect((await ledger()).filter((l) => l.kind === "reversal")).toHaveLength(1);
  });

  it("two sweeps racing on the same failed run: one settles it, one reversal", async () => {
    await chargedRun();
    const before = await balance();
    const read = engine({ state: "failed", jobRef: "job-1" });
    await Promise.all([sweep({ readEngine: read }), sweep({ readEngine: read })]);
    await sweep({ readEngine: read, now: at(20_000) });
    expect(await balance()).toBe(before + 1000);
    expect((await ledger()).filter((l) => l.kind === "reversal")).toHaveLength(1);
    expect((await runs()).filter((r) => r.state === "failed")).toHaveLength(1);
  });

  it("an abandoned run is never refunded: only a failure the engine confirms is (Nick, Dec 6)", async () => {
    await chargedRun();
    const before = await balance();
    await sweep({ readEngine: engine({ state: "running" }) });
    const out = await sweep({ readEngine: engine({ state: "running" }), now: at(13 * 60_000) });
    expect(out).toMatchObject({ abandoned: 1, creditsReturned: 0 });
    expect(await balance()).toBe(before);
    expect((await ledger()).filter((l) => l.kind === "reversal")).toHaveLength(0);
    expect((await onlyRun()).state).toBe("abandoned");
  });

  it("an engine that cannot be read never times a run out, refunds it or pushes it", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    await chargedRun();
    const before = await balance();
    const down = async () => {
      throw new Error("engine not configured");
    };
    await sweep({ readEngine: down });
    const out = await sweep({ readEngine: down, now: at(13 * 60_000) });
    expect(out.abandoned).toBe(0);
    expect((await onlyRun()).state).toBe("queued");
    await sweep({ readEngine: down, now: at(13 * 60_000 + 6_000) });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(await balance()).toBe(before);
  });

  it("a run never looked at is read before it can time out (a backlog from a paused sweep)", async () => {
    await chargedRun();
    const read = vi.fn(engine({ state: "ready", jobRef: "job-1" }));
    const out = await sweep({ readEngine: read, now: at(40 * 60_000) });
    expect(read).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ abandoned: 0, ready: 1 });
  });

  it("past a day with the engine still silent: closed quietly, no push, no refund", async () => {
    await seedDevice(A, "https://push.test/a-phone");
    await chargedRun();
    const before = await balance();
    const down = async () => {
      throw new Error("network");
    };
    await sweep({ readEngine: down });
    const out = await sweep({ readEngine: down, now: at(24 * 60 * 60_000 + 1_000) });
    expect(out.abandoned).toBe(1);
    expect(await onlyRun()).toMatchObject({ state: "abandoned", error_class: "engine_unreachable" });
    await sweep({ readEngine: down, now: at(24 * 60 * 60_000 + 10_000) });
    expect(sendNotification).not.toHaveBeenCalled();
    expect(await balance()).toBe(before);
  });

  it("a ready run is never reversed", async () => {
    await chargedRun();
    const before = await balance();
    await sweep({ readEngine: engine({ state: "ready", jobRef: "job-1" }) });
    expect(await balance()).toBe(before);
    expect((await ledger()).map((l) => l.kind)).toEqual(["spend"]);
  });

  it("a run registered with no charge reverses nothing and claims no refund", async () => {
    await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "job-9", address: "9 Elm St" });
    await seedDevice(A, "https://push.test/a-phone");
    const out = await sweep({ readEngine: engine({ state: "failed", jobRef: "job-9" }) });
    expect(out).toMatchObject({ failed: 1, creditsReturned: 0 });
    await sweep({ readEngine: engine({ state: "failed" }), now: at(6_000) });
    expect(pushedPayloads()[0]!.body).toBe("9 Elm St. Tap to try again.");
  });

  it("a credit ref that was never spent cannot make the push claim a refund", async () => {
    await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "job-5", creditRunId: "web-never-charged", address: "5 Oak St" });
    await seedDevice(A, "https://push.test/a-phone");
    await sweep({ readEngine: engine({ state: "failed", jobRef: "job-5" }) });
    await sweep({ readEngine: engine({ state: "failed" }), now: at(6_000) });
    expect((await onlyRun()).credits_returned).toBe(false);
    expect(pushedPayloads()[0]!.body).not.toMatch(/Credits returned/);
  });

  it("another person's spend cannot be reversed through a run registered under a different owner", async () => {
    await chargedRun(); // A paid
    await register({ kind: "feasibility", parcelNodeId: PARCEL, jobRef: "job-b", creditRunId: "web-77" }, B);
    const before = await balance();
    await sweep({ readEngine: engine({ state: "failed", jobRef: "job-b" }) });
    // B's run names A's ref, but the reversal is looked up under B: A's balance is untouched.
    expect(await balance()).toBe(before);
    expect((await ledger()).map((l) => l.kind)).toEqual(["spend"]);
  });
});

describe("device toggles API", () => {
  const ENDPOINT = "https://push.test/a-phone";
  async function auth(userId = A) {
    return { Authorization: `Bearer ${(await createPeSessionToken(userId)).token}` };
  }

  it("reads defaults for an unknown device, then saves and reads each toggle per device", async () => {
    await seedDevice(A, ENDPOINT);
    await seedDevice(A, "https://push.test/a-laptop");
    const base = await request(getApp()).get("/api/watching/push/prefs").query({ endpoint: ENDPOINT }).set(await auth());
    expect(base.body).toEqual({ subscribed: true, reports: true, watching: true });
    const unknown = await request(getApp()).get("/api/watching/push/prefs").query({ endpoint: "https://push.test/nope" }).set(await auth());
    expect(unknown.body).toEqual({ subscribed: false, reports: true, watching: true });

    const set = await request(getApp()).post("/api/watching/push/prefs").set(await auth()).send({ endpoint: ENDPOINT, reports: false });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ ok: true, reports: false, watching: true });
    const set2 = await request(getApp()).post("/api/watching/push/prefs").set(await auth()).send({ endpoint: ENDPOINT, watching: false });
    expect(set2.body).toEqual({ ok: true, reports: false, watching: false });
    // The other device is untouched.
    const laptop = await request(getApp()).get("/api/watching/push/prefs").query({ endpoint: "https://push.test/a-laptop" }).set(await auth());
    expect(laptop.body).toEqual({ subscribed: true, reports: true, watching: true });
  });

  it("re-subscribing a device keeps its toggles", async () => {
    await seedDevice(A, ENDPOINT, { reports: false });
    await request(getApp())
      .post("/api/watching/push/subscribe")
      .set(await auth())
      .send({ subscription: { endpoint: ENDPOINT, keys: { p256dh: "k2", auth: "a2" } } })
      .expect(200);
    const r = await request(getApp()).get("/api/watching/push/prefs").query({ endpoint: ENDPOINT }).set(await auth());
    expect(r.body.reports).toBe(false);
  });

  it("only the owner can change a device's toggles; empty and anonymous calls are refused", async () => {
    await seedDevice(A, ENDPOINT);
    const other = await request(getApp()).post("/api/watching/push/prefs").set(await auth(B)).send({ endpoint: ENDPOINT, reports: false });
    expect(other.status).toBe(404);
    const probe = await request(getApp()).get("/api/watching/push/prefs").query({ endpoint: ENDPOINT }).set(await auth(B));
    expect(probe.body.subscribed).toBe(false);
    const stillOn = await q<{ notify_reports: boolean }>("SELECT notify_reports FROM pe_push_subscriptions");
    expect(stillOn[0]!.notify_reports).toBe(true);
    expect((await request(getApp()).post("/api/watching/push/prefs").set(await auth()).send({ endpoint: ENDPOINT })).status).toBe(400);
    expect((await request(getApp()).get("/api/watching/push/prefs")).status).toBe(401);
  });
});
