/**
 * The saved-file form of a site-facts/1 document.
 *
 * get_site_facts returns the document inline. With `saveToRoom: true` it also files the SAME bytes in the lot's Naevus room (the job
 * room for the lot, else Smart Site's own property room: the rooms place_my_plan already writes placed-building.json to), so a
 * drafting app can store the file with its job and read it again from the room later. Reading the file back is a plain room read:
 * it is not a property lookup and costs nothing. Saving is free too; the charge is the one lookup get_site_facts already planned.
 *
 * The bytes saved are the bytes served, so the document's own sha256 still checks the file. One document is one file: a repeat save
 * of the same document to the same room is one write (Idempotency-Key). A save that cannot happen never fails the read: the
 * document is already in hand, and the answer says why nothing was filed.
 */
import { B1, B1CallError, type B1Room } from "./naevus-b1.js";
import { lotRooms } from "./place-my-plan.js";

export const SITE_FACTS_FILE_CLIENT_REF = "site-facts/1";
export const SITE_FACTS_FILE_MAX_BYTES = 4 * 1024 * 1024;

export type SiteFactsFileResult =
  | {
      status: "saved";
      fileName: string;
      fileId: string;
      sha256: string;
      byteCount: number;
      room: { name: string; job: string | null; access: "own" | "shared" };
      rereadCostsNothing: true;
      words: string;
    }
  | { status: "not_saved"; reason: string; message: string; jobs?: Array<{ job: string | null; room: string }> };

/** site-facts-48021_90001-1a2b3c4d.json: the parcel and the first 8 hex of the document's own sha256. */
export function siteFactsFileName(parcelId: string, sha256: string): string {
  return `site-facts-${parcelId.replace(/[^0-9A-Za-z_-]/g, "_")}-${sha256.slice(0, 8)}.json`;
}

/**
 * A room in the person's own Naevus account is not one Smart Site can reach (two connectors, no account link), so a miss says
 * where the same bytes already are instead of asking for a room Smart Site cannot make from a chat.
 */
export const KEEP_IT_ELSEWHERE =
  "When this answer has a download link, it is the same file with the same sha256; to keep it in a Naevus room, ask Naevus to save that link to the room.";

const jobKey = (r: B1Room) => (r.job && typeof r.job.key === "string" && r.job.key.trim() ? r.job.key.trim() : null);
const isEditor = (r: B1Room) => r.role === "owner" || r.role === "editor";
const notSaved = (reason: string, message: string, extra: { jobs?: Array<{ job: string | null; room: string }> } = {}): SiteFactsFileResult => ({ status: "not_saved", reason, message, ...extra });

export async function saveSiteFactsFile(
  args: { documentText: string; userId: string; job?: string },
  deps: { b1: B1 | null },
): Promise<SiteFactsFileResult> {
  let doc: { schema?: unknown; parcelId?: unknown; sha256?: unknown };
  try {
    doc = JSON.parse(args.documentText) as typeof doc;
  } catch {
    return notSaved("document_unreadable", "The site facts could not be read back to file them, so nothing was saved.");
  }
  if (doc.schema !== "site-facts/1" || typeof doc.parcelId !== "string" || typeof doc.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(doc.sha256)) {
    return notSaved("document_not_site_facts", "That is not a site-facts/1 document, so nothing was saved.");
  }
  const bytes = new TextEncoder().encode(args.documentText);
  if (bytes.byteLength > SITE_FACTS_FILE_MAX_BYTES) return notSaved("document_too_large", "The site facts are too large to file in a room.");
  if (!deps.b1) return notSaved("rooms_off", "Rooms are not switched on for this account, so the file was not saved. The document above is complete.");
  const parcelId = doc.parcelId;
  const sha256 = doc.sha256;

  let as: string;
  let rooms: B1Room[];
  try {
    as = await deps.b1.endUser(args.userId);
    rooms = await lotRooms(deps.b1, as, parcelId);
  } catch (e) {
    const code = e instanceof B1CallError ? e.code : "rooms_failed";
    return notSaved(`room_${code}`.slice(0, 64), "Smart Site could not reach the property's room just now, so the file was not saved. Nothing was changed. The document above is complete.");
  }
  const rows = (rs: B1Room[]) => rs.slice(0, 20).map((r) => ({ job: jobKey(r), room: r.name }));
  const ask = (args.job ?? "").trim().toLowerCase();
  let room: B1Room | undefined;
  if (ask) {
    room =
      rooms.find((r) => (jobKey(r) ?? "").toLowerCase() === ask) ??
      rooms.find((r) => (r.name ?? "").trim().toLowerCase() === ask) ??
      rooms.find((r) => r.id.toLowerCase() === ask);
    if (!room) return notSaved("job_not_found", `Smart Site has no job or room named "${(args.job ?? "").trim().slice(0, 80)}" on this lot, so the file was not saved. ${KEEP_IT_ELSEWHERE}`, { jobs: rows(rooms) });
  } else {
    const jobs = rooms.filter((r) => jobKey(r));
    const plain = rooms.filter((r) => !jobKey(r));
    if (jobs.length === 1) room = jobs[0];
    else if (jobs.length > 1) return notSaved("job_choose", `${jobs.length} jobs are on this lot. Say which job the file belongs to.`, { jobs: rows(jobs) });
    else if (plain.length === 1) room = plain[0];
    else if (plain.length > 1) return notSaved("room_choose", `${plain.length} rooms are about this lot. Say which room the file belongs in.`, { jobs: rows(plain) });
  }
  if (!room) return notSaved("no_room", `Smart Site has no room on this lot, so the file was not saved. ${KEEP_IT_ELSEWHERE}`);
  if (!isEditor(room)) return notSaved("room_viewer", "Smart Site has view-only access to that room, so the file was not saved. The room owner can change Smart Site to Editor under Apps with access.");

  const fileName = siteFactsFileName(parcelId, sha256);
  try {
    const f = await deps.b1.addFile(as, room.id, fileName, bytes, SITE_FACTS_FILE_CLIENT_REF, `sf1:${sha256}:${room.id}`.slice(0, 200));
    return {
      status: "saved",
      fileName,
      fileId: f.id,
      sha256,
      byteCount: bytes.byteLength,
      room: { name: (room.name ?? "").slice(0, 120), job: jobKey(room), access: room.access === "shared" ? "shared" : "own" },
      rereadCostsNothing: true,
      words: "Saved in the room. Open or download it from the room any time; reading the saved file is not a new lookup and costs nothing.",
    };
  } catch (e) {
    const code = e instanceof B1CallError ? e.code : "rooms_failed";
    return notSaved(`room_${code}`.slice(0, 64), "The file could not be saved to the room just now. Nothing was changed. The document above is complete.");
  }
}
