import { describe, expect, it, vi } from "vitest";

import { B1, B1CallError, type B1Room } from "../src/naevus-b1.js";
import { KEEP_IT_ELSEWHERE, saveSiteFactsFile, siteFactsFileName, SITE_FACTS_FILE_CLIENT_REF } from "../src/site-facts-file.js";

const SHA = "ab12cd34".repeat(8);
const DOC = { schema: "site-facts/1", parcelId: "48021:90001", retrievedAt: "2026-12-23T00:00:00.000Z", sha256: SHA, facts: {} };
const TEXT = JSON.stringify(DOC);

const room = (over: Partial<B1Room> = {}): B1Room => ({ id: "room-1", name: "Example room", role: "owner", archived: false, client_ref: "ss1;p=48021:90001", access: "own", ...over });
const jobRoom = (key: string, id = `room-${key}`, over: Partial<B1Room> = {}): B1Room => room({ id, name: `Job ${key}`, job: { key, parcel_id: "48021:90001" }, ...over });

function fakeB1(rooms: B1Room[], add: (...a: unknown[]) => unknown = () => ({ id: "file-1" })) {
  const addFile = vi.fn(async (...a: unknown[]) => add(...a));
  const b1 = {
    endUser: vi.fn(async () => "eu_1"),
    rooms: vi.fn(async () => rooms),
    addFile,
  } as unknown as B1;
  return { b1, addFile };
}

describe("saveSiteFactsFile", () => {
  it("files the served bytes, byte for byte, under a name from the parcel and the document's own sha256", async () => {
    const { b1, addFile } = fakeB1([jobRoom("REYES-ADU")]);
    const out = await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1 });
    expect(out).toMatchObject({ status: "saved", fileName: "site-facts-48021_90001-ab12cd34.json", sha256: SHA, rereadCostsNothing: true, room: { job: "REYES-ADU" } });
    expect(siteFactsFileName("48021:90001", SHA)).toBe("site-facts-48021_90001-ab12cd34.json");
    const [as, roomId, name, bytes, clientRef, idem] = addFile.mock.calls[0]!;
    expect([as, roomId, name, clientRef]).toEqual(["eu_1", "room-REYES-ADU", "site-facts-48021_90001-ab12cd34.json", SITE_FACTS_FILE_CLIENT_REF]);
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe(TEXT);
    // one document to one room is one write
    expect(idem).toBe(`sf1:${SHA}:room-REYES-ADU`);
  });

  it("never reads the property: no lookup, nothing but room calls", async () => {
    const { b1 } = fakeB1([room()]);
    await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1 });
    expect((b1 as unknown as { endUser: ReturnType<typeof vi.fn> }).endUser).toHaveBeenCalledTimes(1);
  });

  it("falls back to the property room when the lot has no job, and asks when it cannot choose", async () => {
    expect((await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: fakeB1([room()]).b1 })).status).toBe("saved");
    const two = await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: fakeB1([jobRoom("A"), jobRoom("B")]).b1 });
    expect(two).toMatchObject({ status: "not_saved", reason: "job_choose" });
    expect((two as { jobs: unknown[] }).jobs).toHaveLength(2);
    const picked = await saveSiteFactsFile({ documentText: TEXT, userId: "u1", job: "b" }, { b1: fakeB1([jobRoom("A"), jobRoom("B")]).b1 });
    expect(picked).toMatchObject({ status: "saved", room: { job: "B" } });
    expect(await saveSiteFactsFile({ documentText: TEXT, userId: "u1", job: "ZZZ" }, { b1: fakeB1([jobRoom("A")]).b1 })).toMatchObject({ status: "not_saved", reason: "job_not_found" });
  });

  it("a lot with no room Smart Site can reach points at the download link and Naevus, never at a room it cannot make", async () => {
    const none = await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: fakeB1([]).b1 });
    const named = await saveSiteFactsFile({ documentText: TEXT, userId: "u1", job: "305 Hoffman Rd, Bastrop" }, { b1: fakeB1([]).b1 });
    for (const r of [none, named]) {
      const message = (r as { message: string }).message;
      expect(message).toContain(KEEP_IT_ELSEWHERE);
      expect(message).toMatch(/download link/);
      expect(message).not.toMatch(/Make a room/);
    }
    expect(named).toMatchObject({ reason: "job_not_found", jobs: [] });
  });

  it("does not save, and says why, when rooms are off, there is no room, the room is view-only, or the room call fails; nothing is written", async () => {
    expect(await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: null })).toMatchObject({ status: "not_saved", reason: "rooms_off" });
    const none = fakeB1([]);
    expect(await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: none.b1 })).toMatchObject({ status: "not_saved", reason: "no_room" });
    const viewer = fakeB1([room({ role: "viewer" })]);
    expect(await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: viewer.b1 })).toMatchObject({ status: "not_saved", reason: "room_viewer" });
    expect(viewer.addFile).not.toHaveBeenCalled();
    const failing = fakeB1([room()], () => {
      throw new B1CallError(503, "upstream_unreachable");
    });
    expect(await saveSiteFactsFile({ documentText: TEXT, userId: "u1" }, { b1: failing.b1 })).toMatchObject({ status: "not_saved", reason: "room_upstream_unreachable" });
  });

  it("refuses anything that is not a site-facts/1 document", async () => {
    const { b1, addFile } = fakeB1([room()]);
    for (const text of ["not json", JSON.stringify({ ...DOC, schema: "site-facts/2" }), JSON.stringify({ ...DOC, sha256: "short" }), JSON.stringify({ ...DOC, parcelId: 5 })]) {
      expect((await saveSiteFactsFile({ documentText: text, userId: "u1" }, { b1 })).status).toBe("not_saved");
    }
    expect(addFile).not.toHaveBeenCalled();
  });
});
