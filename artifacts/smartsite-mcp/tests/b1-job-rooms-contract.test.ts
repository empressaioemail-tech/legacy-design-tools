import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { pickRoom, roomLot } from "../src/place-my-plan.js";
import type { B1Room } from "../src/naevus-b1.js";

/* The B1 job-rooms contract place_my_plan relies on, pinned to smart-files #976 (fixture names the head). */
const spec = JSON.parse(readFileSync(new URL("./fixtures/b1-openapi-job-rooms-976.json", import.meta.url), "utf8"));
const PARCEL = "48485:102346";

describe("B1 job rooms contract (smart-files #976)", () => {
  it("Room carries the fields place_my_plan reads, with the agreed values", () => {
    const p = spec.Room.properties;
    for (const k of ["id", "name", "role", "access", "job", "archived", "client_ref", "created_at"]) expect(p[k], k).toBeDefined();
    expect(p.role.enum).toEqual(["owner", "editor", "viewer"]);
    expect(p.access.enum).toEqual(["own", "shared"]);
    expect(p.job.type).toContain("null");
    expect(Object.keys(p.job.properties).sort()).toEqual(["address", "key", "parcel_id", "set_at"]);
    expect(p.job.properties.parcel_id.type).toContain("null");
  });

  it("our parcel ids match the parcel_id pattern, and the filters we send exist", () => {
    expect(new RegExp(spec.Room.properties.job.properties.parcel_id.pattern).test(PARCEL)).toBe(true);
    const names = spec.roomsGetParameters.map((q: { name: string }) => q.name);
    expect(names).toEqual(expect.arrayContaining(["parcel_id", "job_key"]));
  });

  it("the job arg is as long as a job key may be", () => {
    expect(spec.Room.properties.job.properties.key.maxLength).toBe(120);
    const key = "J".repeat(120);
    const r: B1Room = { id: "room_a", name: "A", role: "editor", archived: false, access: "shared", job: { key, parcel_id: PARCEL } };
    const got = pickRoom([r, { ...r, id: "room_b", job: { key: "OTHER", parcel_id: PARCEL } }], PARCEL, key);
    expect(got.ok && got.room.id).toBe("room_a");
  });

  it("a job with no parcel falls back to Smart Site's client_ref", () => {
    const r: B1Room = { id: "room_c", name: "C", role: "owner", archived: false, access: "own", client_ref: `ss1;p=${PARCEL}`, job: { key: "SP-0417", parcel_id: null as unknown as string } };
    expect(roomLot(r)).toBe(PARCEL);
  });

  it("errors are {error, message}: the code we map is in error", () => {
    expect(spec.Error.required).toEqual(["error"]);
  });
});
