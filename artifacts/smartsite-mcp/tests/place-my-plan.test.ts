import { describe, expect, it } from "vitest";

import { B1, roomParcelNodeId } from "../src/naevus-b1.js";
import { executePlaceMyPlan, frameAnchor, pickPlanFile, PLAN_FIT_NOT_ALLOWED, readPlacedBuilding } from "../src/place-my-plan.js";
import { buildRecord, frameToLngLat, moveRecord, normalizeDeg, parseRecord, placeRing, PLACED_BUILDING_FILE, US_SURVEY_FOOT_M } from "../src/placed-building.js";
import { planActionMessage, proposedBuildingFrom } from "../src/card/panel-lib.js";
import { planBlockHtml } from "../src/card/answer-first-html.js";

/* Synthetic only: plan "Morgan-house-A101.dxf", no real owner words. */
const PARCEL = "48485:102346";
const pair = (c: number, v: string | number): string => `${c}\n${v}\n`;
function dxfRect(w: number, d: number, insunits = 2): string {
  const pts: Array<[number, number]> = [[0, 0], [w, 0], [w, d], [0, d]];
  let e = pair(0, "LWPOLYLINE") + pair(8, "A-WALL") + pair(90, 4) + pair(70, 1);
  for (const p of pts) e += pair(10, p[0]) + pair(20, p[1]);
  return (
    pair(0, "SECTION") + pair(2, "HEADER") + pair(9, "$INSUNITS") + pair(70, insunits) + pair(0, "ENDSEC") +
    pair(0, "SECTION") + pair(2, "ENTITIES") + e + pair(0, "ENDSEC") + pair(0, "EOF")
  );
}

const CARD = {
  parcelNodeId: PARCEL,
  cardContract: "single-parcel",
  draw: {
    node: PARCEL,
    frame: { units: "us-survey-ft", origin: "centroid", anchor: { lat: 33.9, lon: -98.5 } },
    ring: [[-100, -80], [100, -80], [100, 80], [-100, 80]],
  },
};

type FileRow = { id: string; room_id: string; name: string; kind: string; size: number; version: number; sha256: string | null; share_policy: "owner_only" | null; created_at: string | null };

/** A fake Naevus B1 over fetch: one end user, rooms, files, download links, adds. Records every request (never a real network). */
type RoomRow = { id: string; name?: string; client_ref?: string; role?: string; archived?: boolean; access?: "own" | "shared"; created_at?: string; job?: { key: string; parcel_id: string; address?: string } | null };
function fakeB1(o: { rooms?: RoomRow[]; files?: Record<string, FileRow[]>; bytes?: Record<string, string>; failOn?: { path: RegExp; status: number; error: string } } = {}) {
  const calls: Array<{ method: string; url: string; headers: Record<string, string>; body?: unknown }> = [];
  const files = o.files ?? {};
  const bytes = { ...(o.bytes ?? {}) };
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ method, url, headers, body: init?.body });
    if (o.failOn && o.failOn.path.test(url)) return json(o.failOn.status, { error: o.failOn.error });
    if (url.startsWith("https://bytes.example/")) {
      const id = url.slice("https://bytes.example/".length).split("?")[0]!;
      return new Response(bytes[id] ?? "", { status: bytes[id] === undefined ? 404 : 200 });
    }
    const [path, query = ""] = url.replace("https://naevus.example", "").split("?") as [string, string?];
    const qp = new URLSearchParams(query);
    if (path === "/v1/end-users") return json(200, { id: "eu_" + "a".repeat(32) });
    if (path === "/v1/rooms")
      return json(200, {
        rooms: (o.rooms ?? [])
          .filter((r) => !qp.get("parcel_id") || r.job?.parcel_id === qp.get("parcel_id"))
          .filter((r) => !qp.get("job_key") || r.job?.key === qp.get("job_key"))
          .map((r) => ({ name: "Room", role: r.role ?? "owner", archived: !!r.archived, ...r })),
      });
    let m = /^\/v1\/rooms\/([^/]+)\/files$/.exec(path);
    if (m && method === "GET") return json(200, { files: files[m[1]!] ?? [] });
    if (m && method === "POST") {
      const id = `file_new${++n}`;
      const name = headers["X-Naevus-File-Name"]!;
      bytes[id] = new TextDecoder().decode(init!.body as Uint8Array);
      const row: FileRow = { id, room_id: m[1]!, name, kind: "other", size: 1, version: 1, sha256: null, share_policy: null, created_at: "2026-12-13T00:00:00Z" };
      (files[m[1]!] ??= []).unshift(row);
      return json(201, row);
    }
    m = /^\/v1\/files\/([^/]+)\/download-links$/.exec(path);
    if (m) return json(201, { id: "lnk", url: `https://bytes.example/${m[1]}?sig=secret`, size: (bytes[m[1]!] ?? "").length });
    return json(404, { error: "not_found" });
  }) as typeof fetch;
  return { b1: new B1({ baseUrl: "https://naevus.example", appKey: "nvs_app_test" }, { fetchImpl, newKey: () => "k" }), calls, files, bytes };
}

const ROOM = { id: "room_1", client_ref: `ss1;p=${PARCEL}` };
const planRow = (name = "Morgan-house-A101.dxf", extra: Partial<FileRow> = {}): FileRow => ({ id: "file_plan", room_id: "room_1", name, kind: "dxf", size: 10, version: 3, sha256: "abc", share_policy: null, created_at: "2026-12-12T00:00:00Z", ...extra });
const deps = (b1: B1 | null, card: unknown = CARD) => ({ b1, userId: "u_test", parcelCard: async () => (card ? JSON.stringify(card) : null), now: () => new Date("2026-12-13T12:00:00Z"), newKey: () => "k" });
const body = (r: { content: Array<{ type: string; text?: string }> }) => JSON.parse(r.content[0]!.text!) as Record<string, any>;

describe("placed-building geometry", () => {
  it("turns counter-clockwise and moves the centre", () => {
    expect(placeRing([[10, 0]], { x: 5, y: 5 }, 90)).toEqual([[5, 15]]);
  });
  it("normalizes degrees to -180..180", () => {
    expect(normalizeDeg(270)).toBe(-90);
    expect(normalizeDeg(-190)).toBe(170);
    expect(normalizeDeg(180)).toBe(180);
  });
  it("steps from the anchor in US survey feet, north is +lat, east is +lng", () => {
    const [[lng, lat]] = frameToLngLat({ lat: 30, lon: -97 }, [[0, 1000]]);
    expect(lng).toBe(-97);
    expect((lat - 30) * 111_132.954).toBeCloseTo(1000 * US_SURVEY_FOOT_M, 1);
    const [[lng2]] = frameToLngLat({ lat: 30, lon: -97 }, [[1000, 0]]);
    expect(lng2).toBeGreaterThan(-97);
  });
  it("round-trips a record and refuses one for another parcel or a broken one", () => {
    const r = buildRecord({ parcelNodeId: PARCEL, label: "Your house", source: { fileId: "f", fileName: "Morgan-house-A101.dxf", format: "dxf", version: 1, sha256: null }, planRingFt: [[-10, -5], [10, -5], [10, 5], [-10, 5]], widthFt: 20, depthFt: 10, areaSqFt: 200, anchor: { lat: 33.9, lon: -98.5 }, centerFt: { x: 0, y: 0 }, rotationDeg: 0, now: new Date(0) });
    expect(parseRecord(JSON.stringify(r), PARCEL)).toEqual(r);
    expect(parseRecord(JSON.stringify(r), "48485:1")).toBeNull();
    expect(parseRecord("{not json", PARCEL)).toBeNull();
    expect(parseRecord(JSON.stringify({ ...r, planRingFt: [[0, 0]] }), PARCEL)).toBeNull();
    const m = moveRecord(r, { eastFt: 12, northFt: -3, turnDeg: 400 }, new Date(1));
    expect(m.centerFt).toEqual({ x: 12, y: -3 });
    expect(m.rotationDeg).toBe(40);
    expect(m.ringLngLat[0]![0]).toBeGreaterThan(r.ringLngLat[0]![0]);
  });
});

describe("room and file picking", () => {
  it("reads the parcel from a room's client_ref, with or without a building", () => {
    expect(roomParcelNodeId(`ss1;p=${PARCEL}`)).toBe(PARCEL);
    expect(roomParcelNodeId(`ss1;p=${PARCEL};b=house,40,30,-98.5,33.9,0`)).toBe(PARCEL);
    expect(roomParcelNodeId("ss1;p=nope")).toBeNull();
    expect(roomParcelNodeId(undefined)).toBeNull();
  });
  it("picks the one DXF, asks which when there are two, and says what to do for Revit, IFC/PDF or nothing", () => {
    expect(pickPlanFile([planRow()], undefined)).toMatchObject({ ok: true });
    const two = pickPlanFile([planRow(), planRow("Morgan-garage.dxf", { id: "f2" })], undefined);
    expect(two.ok).toBe(false);
    if (!two.ok) expect(body(two.result)).toMatchObject({ reason: "plan_file_choose" });
    const byName = pickPlanFile([planRow(), planRow("Morgan-garage.dxf", { id: "f2" })], "garage");
    expect(byName.ok && byName.file.id).toBe("f2");
    const rvt = pickPlanFile([planRow("Morgan.rvt")], undefined);
    expect(!rvt.ok && body(rvt.result).reason).toBe("plan_file_revit");
    const pdf = pickPlanFile([planRow("Morgan.pdf")], undefined);
    expect(!pdf.ok && body(pdf.result).reason).toBe("plan_file_share_image");
    const none = pickPlanFile([], undefined);
    expect(!none.ok && body(none.result).reason).toBe("plan_file_missing");
    const notFound = pickPlanFile([planRow()], "barn");
    expect(!notFound.ok && body(notFound.result).reason).toBe("plan_file_not_found");
  });
  it("reads the frame anchor only from a centroid frame or the top-level anchor", () => {
    expect(frameAnchor(CARD)).toEqual({ lat: 33.9, lon: -98.5 });
    expect(frameAnchor({ draw: { frame: { origin: "corner", anchor: { lat: 1, lon: 1 } } } })).toBeNull();
    expect(frameAnchor({ anchor: { lat: 33, lon: -97 } })).toEqual({ lat: 33, lon: -97 });
  });
});

describe("place_my_plan", () => {
  it("rooms off: a plain refusal, nothing called", async () => {
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(null));
    expect(body(r)).toMatchObject({ status: "refused", reason: "rooms_off" });
  });

  it("no outline on record: refused before any room call", async () => {
    const f = fakeB1({ rooms: [ROOM] });
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1, { parcelNodeId: PARCEL, draw: { ring: [] } }));
    expect(body(r).reason).toBe("plan_parcel_no_outline");
    expect(f.calls).toHaveLength(0);
  });

  it("no room for the parcel: says how to make one", async () => {
    const f = fakeB1({ rooms: [{ id: "room_x", client_ref: "ss1;p=48485:999" }] });
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1));
    expect(body(r).reason).toBe("plan_no_room");
  });

  it("show: reads the DXF through a download link, draws it dashed (to_confirm), stores nothing, carries the fits-is-not-allowed line", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: dxfRect(40, 30) } });
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1));
    const b = body(r);
    expect(b.proposedBuilding).toMatchObject({ status: "to_confirm", fileName: "Morgan-house-A101.dxf", format: "dxf", widthFt: 40, depthFt: 30, areaSqFt: 1200, parcelNodeId: PARCEL, from: "layer A-WALL" });
    expect(b.proposedBuilding.ringFt).toHaveLength(4);
    expect(b.planFitNote).toBe(PLAN_FIT_NOT_ALLOWED);
    expect(b.answerGuidance).toContain(PLAN_FIT_NOT_ALLOWED);
    expect(b.cardContract).toBe("single-parcel");
    expect(f.calls.some((c) => c.method === "POST" && /\/files$/.test(c.url))).toBe(false);
    // the delegated end user acts; the app key is the bearer; the link is fetched server side and never returned
    const linkCall = f.calls.find((c) => /download-links$/.test(c.url))!;
    expect(linkCall.headers["X-Naevus-On-Behalf-Of"]).toMatch(/^eu_/);
    expect(linkCall.headers.Authorization).toBe("Bearer nvs_app_test");
    expect(JSON.stringify(b)).not.toContain("sig=secret");
    expect(JSON.stringify(b)).not.toContain("bytes.example");
  });

  it("place: stores placed-building.json in the room, placed status; a retry uses the same idempotency key", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: dxfRect(40, 30) } });
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place", label: "Your house" }, deps(f.b1));
    expect(body(r).proposedBuilding).toMatchObject({ status: "placed", label: "Your house" });
    const add = f.calls.find((c) => c.method === "POST" && /\/rooms\/room_1\/files$/.test(c.url))!;
    expect(add.headers["X-Naevus-File-Name"]).toBe(PLACED_BUILDING_FILE);
    const stored = parseRecord(f.bytes.file_new1!, PARCEL)!;
    expect(stored.source).toMatchObject({ fileId: "file_plan", fileName: "Morgan-house-A101.dxf", version: 3 });
    expect(stored.ringLngLat).toHaveLength(4);
    const idem1 = add.headers["Idempotency-Key"];
    const f2 = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: dxfRect(40, 30) } });
    await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place", label: "Your house" }, deps(f2.b1));
    expect(f2.calls.find((c) => c.method === "POST" && /\/rooms\/room_1\/files$/.test(c.url))!.headers["Idempotency-Key"]).toBe(idem1);
  });

  it("move: reads the stored building, moves and turns it, stores the new one; readPlacedBuilding returns the newest", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: dxfRect(40, 30) } });
    await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place", eastFt: 0, northFt: 0, turnDeg: 0 }, deps(f.b1));
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "move", eastFt: 15, turnDeg: -90 }, deps(f.b1));
    expect(body(r).proposedBuilding.status).toBe("placed");
    const read = await readPlacedBuilding(f.b1, "u_test", PARCEL);
    const latest = read.ok ? read.record : null;
    expect(latest?.centerFt).toEqual({ x: 15, y: 0 });
    expect(latest?.rotationDeg).toBe(-90);
  });

  it("move with nothing placed, or nothing to move by: plain refusals", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] } });
    expect(body(await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "move", eastFt: 5 }, deps(f.b1))).reason).toBe("plan_not_placed");
    const g = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: dxfRect(40, 30) } });
    await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place" }, deps(g.b1));
    expect(body(await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "move" }, deps(g.b1))).reason).toBe("plan_move_empty");
  });

  it("an owner_only plan and a 403 from B1 are refused in words, never the raw upstream", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow("Morgan-house-A101.dxf", { share_policy: "owner_only" })] } });
    expect(body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1))).reason).toBe("room_share_policy_owner_only");
    const g = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, failOn: { path: /download-links$/, status: 403, error: "role_insufficient" } });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(g.b1)));
    expect(b.reason).toBe("room_role_insufficient");
    expect(b.message).toMatch(/owner or editor/);
  });

  it("an unreadable DXF passes the reader's plain refusal through", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [planRow()] }, bytes: { file_plan: "AutoCAD Binary DXF\r\n\u001a\u0000" } });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1)));
    expect(b.reason).toBe("plan_binary_dxf");
    expect(b.fileName).toBe("Morgan-house-A101.dxf");
  });

  it("falsifier: a building given by its dimensions is shown with no file, no room and rooms off", async () => {
    const r = await executePlaceMyPlan({ parcelNodeId: PARCEL, footprint: { widthFt: 32, depthFt: 28 } }, deps(null));
    expect(body(r).proposedBuilding).toMatchObject({ status: "to_confirm", format: "dimensions", widthFt: 32, depthFt: 28 });
    expect(body(r).fit.fits).toBe(true);
  });

  it("refuses a bad parcel id", async () => {
    expect(body(await executePlaceMyPlan({ parcelNodeId: "nope" }, deps(null))).reason).toBe("plan_parcel_invalid");
  });
});

describe("a catalog plan as the source (plan fit, hauska-map #605)", () => {
  const base = buildRecord({ parcelNodeId: PARCEL, label: "Your house", source: { kind: "listing", offerId: "offer_test_1", title: "Test Plan A" }, planRingFt: [[-12, -16], [12, -16], [12, 16], [-12, 16]], widthFt: 24, depthFt: 32, areaSqFt: 768, anchor: { lat: 33.9, lon: -98.5 }, centerFt: { x: 0, y: 0 }, rotationDeg: 0, now: new Date(0) });
  it("parses and keeps a listing source, and a move keeps it", () => {
    const r = parseRecord(JSON.stringify(base), PARCEL)!;
    expect(r.source).toEqual({ kind: "listing", offerId: "offer_test_1", title: "Test Plan A" });
    expect(moveRecord(r, { eastFt: 5 }, new Date(1)).source).toEqual(r.source);
  });
  it("refuses a listing with no offer id, and an unknown kind", () => {
    expect(parseRecord(JSON.stringify({ ...base, source: { kind: "listing", title: "x" } }), PARCEL)).toBeNull();
    expect(parseRecord(JSON.stringify({ ...base, source: { kind: "other", fileId: "f", fileName: "a.dxf", format: "dxf" } }), PARCEL)).toBeNull();
  });
  it("moving a placed catalog plan answers with its title and says plan listing on the card", async () => {
    const f = fakeB1({ rooms: [ROOM], files: { room_1: [{ ...planRow(PLACED_BUILDING_FILE), id: "pb1" }] }, bytes: { pb1: JSON.stringify({ ...base, parcelNodeId: PARCEL }) } });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "move", eastFt: 3 }, deps(f.b1)));
    expect(b.proposedBuilding.fileName).toBe("Test Plan A");
    expect(planBlockHtml(proposedBuildingFrom(b.proposedBuilding)!)).toContain("(plan listing)");
  });
});

describe("job rooms (board SZCSeNZ5)", () => {
  const JOB_A: RoomRow = { id: "room_job_a", name: "Morgan ADU", role: "editor", access: "shared", created_at: "2026-12-10T00:00:00Z", job: { key: "MORGAN-ADU", parcel_id: PARCEL } };
  const JOB_B: RoomRow = { id: "room_job_b", name: "Stock plan", role: "editor", access: "shared", created_at: "2026-12-12T00:00:00Z", job: { key: "SP-0417", parcel_id: PARCEL } };
  const OWN = { id: "room_1", client_ref: `ss1;p=${PARCEL}`, created_at: "2026-12-13T00:00:00Z" };
  const dxf = (room: string) => ({ files: { [room]: [planRow("Morgan-house-A101.dxf", { room_id: room })] }, bytes: { file_plan: dxfRect(40, 30) } });

  it("a shared job room wins over Smart Site's own room, and the card names the job and the access", async () => {
    const f = fakeB1({ rooms: [OWN, JOB_A], ...dxf("room_job_a") });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1)));
    expect(b.proposedBuilding.status).toBe("to_confirm");
    expect(b.proposedBuilding.room).toEqual({ job: "MORGAN-ADU", room: "Morgan ADU", access: "shared", role: "editor" });
    expect(f.calls.some((c) => c.url.endsWith(`/v1/rooms?parcel_id=${encodeURIComponent(PARCEL)}`))).toBe(true);
    expect(f.calls.some((c) => c.url.includes("/v1/rooms/room_job_a/files"))).toBe(true);
    const html = planBlockHtml(proposedBuildingFrom(b.proposedBuilding)!);
    expect(html).toContain("MORGAN-ADU");
    expect(html).toContain("Shared with you. You are an editor.");
    expect(html).toContain('data-job="MORGAN-ADU"');
    expect(html).toContain("Not this job");
    expect(html).toContain(PLAN_FIT_NOT_ALLOWED);
    expect(html).not.toMatch(/\$|credit/i);
  });

  it("two jobs on one lot asks which, never the newest; the job arg skips the question", async () => {
    const f = fakeB1({ rooms: [JOB_A, JOB_B], ...dxf("room_job_a") });
    const ask = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1)));
    expect(ask.reason).toBe("plan_job_choose");
    expect(ask.message).toContain("MORGAN-ADU");
    expect(ask.message).toContain("SP-0417");
    expect(f.calls.some((c) => /\/files$/.test(c.url))).toBe(false);
    const got = body(await executePlaceMyPlan({ parcelNodeId: PARCEL, job: "morgan-adu" }, deps(f.b1)));
    expect(got.proposedBuilding.room.job).toBe("MORGAN-ADU");
    const none = body(await executePlaceMyPlan({ parcelNodeId: PARCEL, job: "NOPE" }, deps(f.b1)));
    expect(none.reason).toBe("plan_job_not_found");
  });

  it("two rooms with no job ask which room; a job on another parcel never matches", async () => {
    const f = fakeB1({ rooms: [OWN, { id: "room_2", name: "Second", client_ref: `ss1;p=${PARCEL}` }, { ...JOB_A, job: { key: "ELSEWHERE", parcel_id: "48485:9" } }] });
    expect(body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1))).reason).toBe("plan_room_choose");
  });

  it("a viewer grant says what to change, and reads nothing", async () => {
    const f = fakeB1({ rooms: [{ ...JOB_A, role: "viewer" }], ...dxf("room_job_a") });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1)));
    expect(b.reason).toBe("plan_room_viewer");
    expect(b.message).toContain("Apps with access");
    expect(f.calls.some((c) => c.url.includes("download-links"))).toBe(false);
  });

  it("a taken-back grant is said plainly", async () => {
    const f = fakeB1({ rooms: [JOB_A], ...dxf("room_job_a"), failOn: { path: /room_job_a\/files/, status: 403, error: "access_revoked" } });
    const b = body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1)));
    expect(b.reason).toBe("room_access_revoked");
    expect(b.message).toBe("Access to that room was taken back by its owner.");
  });

  it("a server from before job rooms (400 on the filter) still finds the property room", async () => {
    const f = fakeB1({ rooms: [OWN], ...dxf("room_1"), failOn: { path: /\?parcel_id=/, status: 400, error: "bad_query" } });
    expect(body(await executePlaceMyPlan({ parcelNodeId: PARCEL }, deps(f.b1))).proposedBuilding.status).toBe("to_confirm");
  });

  it("with_building reads the same room and asks the same question on two jobs", async () => {
    const f = fakeB1({ rooms: [JOB_A, JOB_B] });
    const r = await readPlacedBuilding(f.b1, "u_test", PARCEL);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(body(r.result).reason).toBe("plan_job_choose");
  });

  it("placing in a job room saves the lot under the job name, free; show and a plain room save nothing; a failed save still places", async () => {
    const saves: Array<[string, string]> = [];
    const saveJobLot = async (id: string, label: string) => (saves.push([id, label]), label);
    const job = { ...JOB_A, job: { key: "MORGAN-ADU", parcel_id: PARCEL, address: "1 Test St, Wichita Falls, TX" } };
    const f = fakeB1({ rooms: [job], ...dxf("room_job_a") });
    await executePlaceMyPlan({ parcelNodeId: PARCEL }, { ...deps(f.b1), saveJobLot });
    expect(saves).toEqual([]);
    const placed = body(await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place" }, { ...deps(f.b1), saveJobLot }));
    expect(saves).toEqual([[PARCEL, "MORGAN-ADU · 1 Test St"]]);
    expect(placed.proposedBuilding.room.savedAs).toBe("MORGAN-ADU · 1 Test St");
    expect(planBlockHtml(proposedBuildingFrom(placed.proposedBuilding)!)).toContain("Saved as");
    const g = fakeB1({ rooms: [OWN], ...dxf("room_1") });
    await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place" }, { ...deps(g.b1), saveJobLot });
    expect(saves.length).toBe(1);
    const h = fakeB1({ rooms: [job], ...dxf("room_job_a") });
    const failed = body(await executePlaceMyPlan({ parcelNodeId: PARCEL, action: "place" }, { ...deps(h.b1), saveJobLot: async () => { throw new Error("down"); } }));
    expect(failed.placed).toBe(true);
    expect(failed.proposedBuilding.room.savedAs).toBeUndefined();
  });

  it("the card buttons carry the job into the next call", () => {
    expect(planActionMessage("place-plan", PARCEL, "Morgan-house-A101.dxf", "MORGAN-ADU")).toContain(", job MORGAN-ADU.");
    expect(planActionMessage("siteplan-pdf", PARCEL, "", "SP-0417")).toContain("with_building true, job SP-0417.");
    expect(planActionMessage("place-plan", PARCEL, "", "bad\"job<")).not.toContain("job bad");
  });
});

describe("plan card", () => {
  it("parses the result's building and draws the confirm and placed blocks with the check line and no price", () => {
    const view = proposedBuildingFrom({ status: "to_confirm", label: "Your house", fileName: "Morgan-house-A101.dxf", format: "dxf", from: "layer A-WALL", widthFt: 40, depthFt: 30, areaSqFt: 1200, ringFt: [[-20, -15], [20, -15], [20, 15], [-20, 15]], notes: [], parcelNodeId: PARCEL })!;
    const html = planBlockHtml(view);
    expect(html).toContain("Is this your building?");
    expect(html).toContain('data-act="place-plan"');
    expect(html).toContain(`data-node="${PARCEL}"`);
    expect(html).toContain(PLAN_FIT_NOT_ALLOWED);
    expect(html).not.toMatch(/\$|¢|credit/i);
    const placed = planBlockHtml({ ...view, status: "placed" });
    expect(placed).toContain("Your house is on the lot");
    expect(placed).toContain('data-act="flood-with-house"');
    expect(placed).not.toMatch(/\$|¢|credit/i);
  });
  it("each button asks for the matching call, and nothing for an unknown act or a bad parcel", () => {
    expect(planActionMessage("place-plan", PARCEL, "Morgan-house-A101.dxf")).toMatch(/place_my_plan, action place/);
    expect(planActionMessage("siteplan-dxf", PARCEL, "")).toMatch(/kind siteplan, format dxf, with_building true/);
    expect(planActionMessage("flood-with-house", PARCEL, "")).toMatch(/kind flood, with_building true/);
    expect(planActionMessage("move-plan", PARCEL, "")).toMatch(/action move/);
    expect(planActionMessage("nope", PARCEL, "")).toBeNull();
    expect(planActionMessage("place-plan", "x", "")).toBeNull();
  });
});
