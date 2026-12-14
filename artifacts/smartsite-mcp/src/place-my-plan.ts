/**
 * place_my_plan (own-plan-file board 3ey37a4s, approved by Nick 12-13, connector first).
 *
 * The person names a plan file that is in the property's Naevus room. Smart Site reads the building outline from it and shows it
 * DASHED on the lot: nothing is placed until they say so (action "show", the default). "place" stores the placed building as
 * placed-building.json in the room; "move" moves or turns the stored one. Read, confirm, place and move are free (D6); the
 * outputs (site plan, flood with the building) keep their prices on export_instrument.
 *
 * Fits is not the same as allowed: every answer carries the check-with-the-city line. No price on the card.
 * DXF only today; IFC and vector PDF come next and are refused plainly, as are Revit .rvt and scans.
 */

import type { ToolResult } from "./tools-types.js";
import { B1, B1CallError, roomParcelNodeId, type B1Room, type B1RoomFile } from "./naevus-b1.js";
import { readDxfOutline } from "./plan-file/dxf-outline.js";
import {
  PLACED_BUILDING_CLIENT_REF,
  PLACED_BUILDING_FILE,
  buildRecord,
  moveRecord,
  parseRecord,
  placeRing,
  type PlacedBuildingRecord,
  type Pt,
} from "./placed-building.js";

export const PLAN_FIT_NOT_ALLOWED = "Fits is not the same as allowed. Check with the city or county before you build.";
export const PLACE_ACTIONS = ["show", "place", "move"] as const;
export type PlaceAction = (typeof PLACE_ACTIONS)[number];

export type PlaceMyPlanArgs = {
  parcelNodeId: string;
  file?: string;
  action?: PlaceAction;
  label?: string;
  eastFt?: number;
  northFt?: number;
  turnDeg?: number;
};

export type PlaceMyPlanDeps = {
  b1: B1 | null;
  userId: string;
  /** The free single-parcel lookup for this parcel, wired for the card (find_parcel's own result), as JSON text. */
  parcelCard: (parcelNodeId: string) => Promise<string | null>;
  now?: () => Date;
  newKey?: () => string;
};

const PARCEL_RE = /^[0-9]{5}:[A-Za-z0-9._-]{1,40}$/;
const MAX_MOVE_FT = 2000;

function refusal(reason: string, message: string, extra: Record<string, unknown> = {}): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ status: "refused", reason, reasonDisplayText: message, message, ...extra }) }],
    isError: false,
  };
}

const B1_WORDS: Record<string, string> = {
  role_insufficient: "Smart Site can only read files in a room where you are an owner or editor.",
  share_policy_owner_only: "That file is marked owner only in its room, so Smart Site does not read it.",
  owner_only: "That file is marked owner only in its room, so Smart Site does not read it.",
  file_too_large: "That plan file is too large to read here (the limit is 30 MB).",
  link_expired: "The file link ran out before it was read. Ask again.",
  delegation_revoked: "This account's access to its Naevus rooms was turned off.",
  end_user_revoked: "This account's access to its Naevus rooms was turned off.",
};

function b1Failure(e: unknown): ToolResult {
  const code = e instanceof B1CallError ? e.code : "rooms_failed";
  const words = B1_WORDS[code] ?? "Smart Site could not reach the property's room just now. Nothing was changed. Try again in a minute.";
  return refusal(`room_${code}`.slice(0, 64), words);
}

const ext = (name: string) => (/\.([a-z0-9]{2,5})$/i.exec(name.trim())?.[1] ?? "").toLowerCase();

/** Picks the plan file. A file id matches exactly; a name matches case-insensitively, whole name first, then contains. */
export function pickPlanFile(files: B1RoomFile[], ask: string | undefined): { ok: true; file: B1RoomFile } | { ok: false; result: ToolResult } {
  const plans = files.filter((f) => f.name !== PLACED_BUILDING_FILE);
  const q = (ask ?? "").trim();
  let pool = plans;
  if (q) {
    const byId = plans.filter((f) => f.id === q);
    const lower = q.toLowerCase();
    const whole = plans.filter((f) => f.name.toLowerCase() === lower);
    const part = plans.filter((f) => f.name.toLowerCase().includes(lower));
    pool = byId.length ? byId : whole.length ? whole : part;
    if (pool.length === 0) {
      return { ok: false, result: refusal("plan_file_not_found", `There is no file named like "${q.slice(0, 80)}" in this property's room. Add it to the room in Smart Site, then ask again.`, { files: plans.slice(0, 20).map((f) => f.name) }) };
    }
  }
  const dxf = pool.filter((f) => ext(f.name) === "dxf");
  if (dxf.length === 1) return { ok: true, file: dxf[0]! };
  if (dxf.length > 1) {
    return {
      ok: false,
      result: refusal("plan_file_choose", `This room has ${dxf.length} DXF plans. Which one is the building? ${dxf.slice(0, 8).map((f) => f.name).join(", ")}.`, { files: dxf.slice(0, 20).map((f) => f.name) }),
    };
  }
  const kinds = new Set(pool.map((f) => ext(f.name)));
  if (kinds.has("rvt") || kinds.has("rfa")) return { ok: false, result: refusal("plan_file_revit", "Smart Site cannot read a Revit file. Export the floor plan from Revit as a DXF, add it to the room, and ask again.") };
  if (kinds.has("ifc") || kinds.has("pdf")) return { ok: false, result: refusal("plan_file_format_next", "Reading a building from IFC or PDF comes next. For now, add the plan as a DXF to the room and ask again.") };
  return { ok: false, result: refusal("plan_file_missing", "There is no plan file in this property's room yet. Add your plan as a DXF in Smart Site, then ask again.") };
}

/** The parcel draw frame's anchor (the parcel centroid), from the free lookup result. */
export function frameAnchor(card: Record<string, unknown>): { lat: number; lon: number } | null {
  const draw = card.draw as Record<string, unknown> | undefined;
  const frame = draw?.frame as Record<string, unknown> | undefined;
  const fa = frame?.origin === "centroid" ? (frame.anchor as Record<string, unknown> | undefined) : undefined;
  const top = card.anchor as Record<string, unknown> | undefined;
  for (const a of [fa, top]) {
    if (!a) continue;
    const lat = a.lat;
    const lon = a.lon ?? a.lng;
    if (typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0 && lon !== 0 && Math.abs(lat) <= 85 && Math.abs(lon) <= 180) {
      return { lat, lon };
    }
  }
  return null;
}

function hasRing(card: Record<string, unknown>): boolean {
  const draw = card.draw as Record<string, unknown> | undefined;
  return Array.isArray(draw?.ring) && (draw!.ring as unknown[]).length >= 3;
}

type Building = {
  status: "to_confirm" | "placed";
  label: string;
  fileName: string;
  format: "dxf";
  from: string;
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  ringFt: Pt[];
  notes: string[];
};

function answer(card: Record<string, unknown>, b: Building, parcelNodeId: string, extra: Record<string, unknown>): ToolResult {
  const out = {
    ...card,
    proposedBuilding: { ...b, parcelNodeId },
    planFitNote: PLAN_FIT_NOT_ALLOWED,
    answerGuidance:
      (b.status === "to_confirm"
        ? "Ask whether the dashed outline is their building; nothing is placed until they say so. "
        : "The building is placed. Offer nothing else unless asked; the card has the site plan, flood and move buttons. ") +
      "Answer in one or two plain sentences and always add: " +
      PLAN_FIT_NOT_ALLOWED,
    ...extra,
  };
  return { content: [{ type: "text", text: JSON.stringify(out) }], isError: false };
}

const clampMove = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(-MAX_MOVE_FT, Math.min(MAX_MOVE_FT, n)) : 0);
const cleanLabel = (s: unknown) => {
  const t = typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return t || "Your building";
};

export async function executePlaceMyPlan(args: PlaceMyPlanArgs, deps: PlaceMyPlanDeps): Promise<ToolResult> {
  const parcelNodeId = (args.parcelNodeId ?? "").trim();
  if (!PARCEL_RE.test(parcelNodeId)) return refusal("plan_parcel_invalid", "Give the property's parcel id (for example 48485:102346).");
  const action: PlaceAction = args.action ?? "show";
  const now = deps.now ?? (() => new Date());
  const newKey = deps.newKey ?? (() => globalThis.crypto.randomUUID());
  if (!deps.b1) {
    return refusal("rooms_off", "Your plan file is read from the property's room in Smart Site, and rooms are not switched on for this account yet.");
  }
  const b1 = deps.b1;

  // The parcel first: without its outline on record there is nothing to place the building on.
  const cardText = await deps.parcelCard(parcelNodeId).catch(() => null);
  let card: Record<string, unknown> = {};
  try {
    card = cardText ? (JSON.parse(cardText) as Record<string, unknown>) : {};
  } catch {
    card = {};
  }
  const anchor = frameAnchor(card);
  if (!anchor || !hasRing(card)) {
    return refusal("plan_parcel_no_outline", "This property's outline is not on record yet, so a building cannot be placed on it.");
  }

  let as: string;
  let room: B1Room | undefined;
  let files: B1RoomFile[];
  try {
    as = await b1.endUser(deps.userId);
    const rooms = await b1.rooms(as);
    const mine = rooms.filter((r) => !r.archived && roomParcelNodeId(r.client_ref) === parcelNodeId);
    // Editor or owner rooms first: those are the ones a download link can be made in.
    room = mine.find((r) => r.role === "owner" || r.role === "editor") ?? mine[0];
    if (!room) {
      return refusal("plan_no_room", "There is no room for this property yet. Open the property in Smart Site, make a room, add your plan file to it, then ask again.");
    }
    files = await b1.files(as, room.id);
  } catch (e) {
    return b1Failure(e);
  }

  const current = files.find((f) => f.name === PLACED_BUILDING_FILE);

  if (action === "move") {
    if (!current) return refusal("plan_not_placed", "No building is placed on this lot yet. Show your plan first, then place it.");
    let rec: PlacedBuildingRecord | null;
    try {
      rec = parseRecord(new TextDecoder().decode(await b1.fileBytes(as, current.id, 1024 * 1024)), parcelNodeId);
    } catch (e) {
      return b1Failure(e);
    }
    if (!rec) return refusal("plan_record_unreadable", "The placed building in this room could not be read. Place your plan again.");
    const eastFt = clampMove(args.eastFt);
    const northFt = clampMove(args.northFt);
    const turnDeg = typeof args.turnDeg === "number" && Number.isFinite(args.turnDeg) ? args.turnDeg : 0;
    if (!eastFt && !northFt && !turnDeg) return refusal("plan_move_empty", "Say how far to move it (feet east or north) or how many degrees to turn it.");
    const moved = moveRecord(rec, { eastFt, northFt, turnDeg }, now());
    try {
      await b1.addFile(as, room.id, PLACED_BUILDING_FILE, new TextEncoder().encode(JSON.stringify(moved)), PLACED_BUILDING_CLIENT_REF, newKey());
    } catch (e) {
      return b1Failure(e);
    }
    return answer(card, recordView(moved, "placed"), parcelNodeId, { placed: true });
  }

  const picked = pickPlanFile(files, args.file);
  if (!picked.ok) return picked.result;
  const file = picked.file;
  if (file.share_policy === "owner_only") return refusal("room_share_policy_owner_only", B1_WORDS.owner_only!);

  let bytes: Uint8Array;
  try {
    bytes = await b1.fileBytes(as, file.id);
  } catch (e) {
    return b1Failure(e);
  }
  const outline = readDxfOutline(bytes);
  if (!outline.ok) return refusal(`plan_${outline.reason}`, outline.message, { fileName: file.name });

  const label = cleanLabel(args.label);
  const from = outline.layer ? `layer ${outline.layer}` : "the largest closed outline";
  // The first showing sits on the parcel centroid, square to north; the person moves or turns it from there.
  const record = buildRecord({
    parcelNodeId,
    label,
    source: { fileId: file.id, fileName: file.name, format: "dxf", version: Number.isFinite(file.version) ? file.version : null, sha256: file.sha256 },
    planRingFt: outline.ringFt,
    widthFt: outline.widthFt,
    depthFt: outline.depthFt,
    areaSqFt: outline.areaSqFt,
    anchor,
    centerFt: { x: clampMove(args.eastFt), y: clampMove(args.northFt) },
    rotationDeg: typeof args.turnDeg === "number" && Number.isFinite(args.turnDeg) ? args.turnDeg : 0,
    now: now(),
  });

  if (action === "show") {
    return answer(card, { ...recordView(record, "to_confirm"), from, notes: outline.notes.slice(0, 3) }, parcelNodeId, { placed: false });
  }

  // action "place": store it in the room. A retry with the same file version and position is one write (Idempotency-Key).
  const idem = `pb:${parcelNodeId}:${file.id}:${file.version}:${record.centerFt.x}:${record.centerFt.y}:${record.rotationDeg}`;
  try {
    await b1.addFile(as, room.id, PLACED_BUILDING_FILE, new TextEncoder().encode(JSON.stringify(record)), PLACED_BUILDING_CLIENT_REF, idem.slice(0, 200));
  } catch (e) {
    return b1Failure(e);
  }
  return answer(card, { ...recordView(record, "placed"), from }, parcelNodeId, { placed: true });
}

function recordView(r: PlacedBuildingRecord, status: Building["status"]): Building {
  return {
    status,
    label: r.label,
    fileName: r.source.fileName,
    format: "dxf",
    from: "",
    widthFt: r.widthFt,
    depthFt: r.depthFt,
    areaSqFt: r.areaSqFt,
    ringFt: placeRing(r.planRingFt, r.centerFt, r.rotationDeg),
    notes: [],
  };
}

/** The current placed building for a parcel, read from its room, for export_instrument with_building. Null when none. */
export async function readPlacedBuilding(b1: B1, userId: string, parcelNodeId: string): Promise<PlacedBuildingRecord | null> {
  const as = await b1.endUser(userId);
  const rooms = (await b1.rooms(as)).filter((r) => !r.archived && roomParcelNodeId(r.client_ref) === parcelNodeId);
  for (const room of rooms) {
    const f = (await b1.files(as, room.id)).find((x) => x.name === PLACED_BUILDING_FILE);
    if (!f) continue;
    const rec = parseRecord(new TextDecoder().decode(await b1.fileBytes(as, f.id, 1024 * 1024)), parcelNodeId);
    if (rec) return rec;
  }
  return null;
}
