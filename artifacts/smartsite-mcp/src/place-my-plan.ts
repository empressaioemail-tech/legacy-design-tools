/**
 * place_my_plan (own-plan-file board 3ey37a4s, approved by Nick 12-13, connector first).
 *
 * The person names a plan file that is in the property's Naevus room. Smart Site reads the building outline from it and shows it
 * DASHED on the lot: nothing is placed until they say so (action "show", the default). "place" stores the placed building as
 * placed-building.json in the room; "move" moves or turns the stored one. Read, confirm, place and move are free (D6); the
 * outputs (site plan, flood with the building) keep their prices on export_instrument.
 *
 * Fits is not the same as allowed: every answer carries the check-with-the-city line. No price on the card.
 * From a file, DXF only; IFC comes next and Revit .rvt is refused plainly. A floor plan image or PDF is read by the host AI,
 * which passes its overall dimensions as `footprint`: that needs no file and no room.
 *
 * Nick 12-29: the starting spot is chosen (plan-place.ts): clear of the existing buildings and inside the setbacks, behind the
 * main building on an improved lot (Nick 12-30: behind first), on the front setback line facing the street on a bare one. eastFt and northFt, when given, are
 * the plan's centre measured from the middle of the lot. A placement is kept by saving the property (save_property with
 * `plan`); where the property is already saved, place and move keep it there. A job room still keeps placed-building.json.
 * Every result says whether it fits at the spot drawn and what was checked.
 *
 * Which room (job rooms board SZCSeNZ5, Nick 12-13): the job room for the lot, own or shared into this account by its owner
 * (GET /v1/rooms?parcel_id=, matching job.parcel_id), else Smart Site's own property room (client_ref "ss1;p=..."). A job room
 * wins over a room with no job. Two or more jobs on one lot, or two or more rooms with no job: ask, never guess the newest.
 * The optional job argument (job name, room name or room id) skips the question.
 */

import { createHash } from "node:crypto";

import type { ToolResult } from "./tools-types.js";
import { B1, B1CallError, roomParcelNodeId, type B1Room, type B1RoomFile } from "./naevus-b1.js";
import { readDxfOutline } from "./plan-file/dxf-outline.js";
import type { PlanContext, SavedPlan } from "./plan-context.js";
import { checkIdeas, MAX_IDEAS, planParts, type PlanIdea } from "./plan-ideas.js";
import { checkFit, siteFor, type PlanFit } from "./plan-fit.js";
import { attachmentRings, checkFootprint, sizeWords, type CheckedFootprint, type Footprint } from "./plan-footprint.js";
import {
  checkedWords, fallbackSpot, findCandidates, findSpot, groundUnder, nearestBuildingFt, nearestLotLineFt, noSpotSentence, parseIntent,
  PLAN_FIT_NOT_ALLOWED, SAVE_TO_KEEP, squareTurn, streetTurn, type Candidate, type Ground, type PlanSite, type Spot,
} from "./plan-place.js";
import { viewParts, type PlanView, type PlanViewIdea } from "./plan-view.js";
import {
  PLACED_BUILDING_CLIENT_REF,
  PLACED_BUILDING_FILE,
  buildRecord,
  moveRecord,
  parseRecord,
  placeRing,
  sourceName,
  type PlacedBuildingRecord,
  type Pt,
} from "./placed-building.js";

export { PLAN_FIT_NOT_ALLOWED, SAVE_TO_KEEP };
export const PLACE_ACTIONS = ["show", "place", "move"] as const;
export type PlaceAction = (typeof PLACE_ACTIONS)[number];

export type PlaceMyPlanArgs = {
  parcelNodeId: string;
  /** The job name (Hauska job or SP-XXXX), room name or room id, when the lot has more than one. */
  job?: string;
  file?: string;
  action?: PlaceAction;
  label?: string;
  eastFt?: number;
  northFt?: number;
  turnDeg?: number;
  /** A plain hint about where on the lot: "between the existing buildings", "near the road", "behind the house". */
  intent?: string;
  /** The building by its dimensions, instead of a plan file in the room. */
  footprint?: Footprint;
  /** Several buildings to check against this lot at once. Nothing is saved or placed. */
  ideas?: PlanIdea[];
};

export type PlaceMyPlanDeps = {
  b1: B1 | null;
  userId: string;
  /** The free single-parcel lookup for this parcel, wired for the card (find_parcel's own result), as JSON text. */
  parcelCard: (parcelNodeId: string) => Promise<string | null>;
  /**
   * Board D6: saves the lot to the person's properties named for the job (only when they have not named it), free, after a
   * place in a job room. Returns the lot's name as stored, or null. A failure never undoes the placement.
   */
  saveJobLot?: (parcelNodeId: string, label: string) => Promise<string | null>;
  /** The free plan-context read (setbacks, street front, existing buildings, saved placement). Null when it cannot be read. */
  planContext?: (parcelNodeId: string) => Promise<PlanContext | null>;
  /** Keeps a placement on a property this account has already saved. Free. */
  keepPlan?: (parcelNodeId: string, plan: SavedPlan) => Promise<boolean>;
  /** The terrain under the lot, free. Null when no model is at hand: the answer then says slope was not checked. */
  terrain?: (parcelNodeId: string, anchor: { lat: number; lon: number }, lot: Pt[]) => Promise<Ground | null>;
  /** FEMA high-risk areas around the lot, frame feet. Asked only when the record shows flood hazard. */
  floodRings?: (anchor: { lat: number; lon: number }) => Promise<Pt[][]>;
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
  role_too_low: "Smart Site has view-only access to that room, so it cannot read the plan file. The room owner can change Smart Site to Editor under Apps with access.",
  access_revoked: "Access to that room was taken back by its owner.",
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
  if (kinds.has("ifc")) return { ok: false, result: refusal("plan_file_format_next", "Reading a building from IFC comes next. For now, add the plan as a DXF to the room, or give the overall width and depth.") };
  if (["png", "jpg", "jpeg", "webp", "pdf"].some((k) => kinds.has(k))) {
    return { ok: false, result: refusal("plan_file_share_image", "Share the plan image in this chat (or give the overall width and depth) and Smart Site will fit it from its dimensions.") };
  }
  return { ok: false, result: refusal("plan_file_missing", "There is no plan file in this property's room yet. Add your plan as a DXF in Smart Site, or give the building's width and depth.") };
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

/** The parcel a room is about: its job's parcel when it has a job, else Smart Site's own client_ref. */
export function roomLot(r: B1Room): string | null {
  const jp = r.job && typeof r.job.parcel_id === "string" ? r.job.parcel_id : "";
  return jp || roomParcelNodeId(r.client_ref);
}

const isEditor = (r: B1Room) => r.role === "owner" || r.role === "editor";
const jobKey = (r: B1Room) => (r.job && typeof r.job.key === "string" && r.job.key.trim() ? r.job.key.trim() : null);

/**
 * Every live room on this lot the end user can reach: job rooms (own or shared in) by ?parcel_id, plus Smart Site's own property
 * rooms by client_ref from the plain list. Job rooms first, then editor rooms, then newest.
 */
export async function lotRooms(b1: B1, as: string, parcelNodeId: string): Promise<B1Room[]> {
  const [byJob, all] = await Promise.all([
    // A server from before job rooms may refuse the filter; the plain list below still finds the property rooms.
    b1.rooms(as, { parcel_id: parcelNodeId }).catch((e: unknown) => {
      if (e instanceof B1CallError && (e.status === 400 || e.status === 422)) return [] as B1Room[];
      throw e;
    }),
    b1.rooms(as),
  ]);
  const seen = new Map<string, B1Room>();
  for (const r of [...byJob, ...all]) if (r && typeof r.id === "string" && !seen.has(r.id)) seen.set(r.id, r);
  const rank = (r: B1Room) => (jobKey(r) ? 0 : 2) + (isEditor(r) ? 0 : 1);
  return [...seen.values()]
    .filter((r) => !r.archived && roomLot(r) === parcelNodeId)
    .sort((a, b) => rank(a) - rank(b) || String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

function roomWords(r: B1Room): string {
  const how = r.access === "shared" ? "shared with you" : "your room";
  return `${how} · ${r.role}`;
}

/** Picks the room. Never guesses between two jobs or between two rooms with no job. */
export function pickRoom(rooms: B1Room[], parcelNodeId: string, ask: string | undefined): { ok: true; room: B1Room } | { ok: false; result: ToolResult } {
  const q = (ask ?? "").trim().toLowerCase();
  let room: B1Room | undefined;
  if (q) {
    room =
      rooms.find((r) => (jobKey(r) ?? "").toLowerCase() === q) ??
      rooms.find((r) => (r.name ?? "").trim().toLowerCase() === q) ??
      rooms.find((r) => r.id.toLowerCase() === q);
    if (!room) {
      if (rooms.length === 0) return { ok: false, result: noRoom() };
      const names = rooms.slice(0, 8).map((r) => jobKey(r) ?? r.name);
      return {
        ok: false,
        result: refusal("plan_job_not_found", `There is no job "${(ask ?? "").trim().slice(0, 80)}" on this lot. On this lot: ${names.join(", ")}.`, { jobs: rooms.slice(0, 20).map(jobRow) }),
      };
    }
  } else {
    const jobs = rooms.filter((r) => jobKey(r));
    const plain = rooms.filter((r) => !jobKey(r));
    if (jobs.length === 1) room = jobs[0];
    else if (jobs.length > 1) {
      return {
        ok: false,
        result: refusal(
          "plan_job_choose",
          `Which job is this plan for? ${jobs.length} jobs are on this lot (${parcelNodeId}): ${jobs.slice(0, 8).map((r) => `${jobKey(r)} (${roomWords(r)})`).join(", ")}. Say the job name.`,
          { jobs: jobs.slice(0, 20).map(jobRow) },
        ),
      };
    } else if (plain.length === 1) room = plain[0];
    else if (plain.length > 1) {
      return {
        ok: false,
        result: refusal("plan_room_choose", `Which room is this plan in? ${plain.length} rooms are about this lot: ${plain.slice(0, 8).map((r) => r.name).join(", ")}. Say the room name.`, {
          jobs: plain.slice(0, 20).map(jobRow),
        }),
      };
    }
  }
  if (!room) return { ok: false, result: noRoom() };
  if (!isEditor(room)) {
    const name = jobKey(room) ?? room.name;
    const msg =
      room.access === "shared"
        ? `Smart Site can see ${name} but needs editor access to read the plan file. The room owner can change Smart Site to Editor under Apps with access.`
        : `You are a viewer in ${name}, so Smart Site cannot read its plan file. Ask the room owner for editor access.`;
    return { ok: false, result: refusal("plan_room_viewer", msg) };
  }
  return { ok: true, room };
}

function jobRow(r: B1Room) {
  return { job: jobKey(r), room: r.name, access: r.access === "shared" ? "shared" : "own", role: r.role };
}

function noRoom(): ToolResult {
  return refusal(
    "plan_no_room",
    "Smart Site has no plan file for this lot. Give your building's width and depth, or share your floor plan here, and Smart Site will put it on the lot. A DXF can also be added to the property's room in Smart Site.",
  );
}

/** What the card says about the room: only when it is a job room or shared in (a plain property room says nothing new). */
export type PlanRoomView = { job: string | null; room: string; access: "own" | "shared"; role: string; savedAs?: string };
function roomView(r: B1Room): PlanRoomView | null {
  const job = jobKey(r);
  if (!job && r.access !== "shared") return null;
  return { job, room: (r.name ?? "").slice(0, 120), access: r.access === "shared" ? "shared" : "own", role: r.role };
}

/** The lot's street line from the free lookup (its address fields or the card headline), or "". */
function cardStreet(card: Record<string, unknown>): string {
  const ic = card.inlineCard as Record<string, unknown> | undefined;
  for (const raw of [card.situsAddress, card.address, card.label, ic?.title]) {
    const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>).value : raw;
    if (typeof v === "string" && v.trim() && !/^parcel\b/i.test(v.trim())) return v;
  }
  return "";
}

/** "REYES-ADU · 2214 Kemp Blvd": the job name and the street line (the job's address, else the card's headline). */
export function jobLotLabel(r: B1Room, card: Record<string, unknown>): string | null {
  const job = jobKey(r);
  if (!job) return null;
  const addr = typeof r.job?.address === "string" && r.job.address.trim() ? r.job.address : cardStreet(card);
  const street = addr.split(",")[0]!.replace(/\s+/g, " ").trim();
  return `${job}${street && street.toLowerCase() !== job.toLowerCase() ? ` · ${street}` : ""}`.slice(0, 120);
}

type Building = {
  status: "to_confirm" | "placed";
  label: string;
  fileName: string;
  format: "dxf" | "ifc" | "pdf" | "listing" | "dimensions";
  from: string;
  widthFt: number;
  depthFt: number;
  areaSqFt: number;
  ringFt: Pt[];
  notes: string[];
  room?: PlanRoomView | null;
  /** From dimensions only: porches and patios, placed, and the sizes in feet and inches. */
  attachments?: Array<{ label: string; ringFt: Pt[] }>;
  sizeText?: string;
  /** False until the property is saved with it. */
  kept?: boolean;
};

function partsOf(r: PlacedBuildingRecord): Array<{ name: string; label: string; ringFt: Pt[] }> {
  if (r.source.kind === "listing" || r.source.format !== "dimensions") return [];
  return attachmentRings(r.planRingFt, r.source.attachments).map((p) => ({ ...p, ringFt: placeRing(p.ringFt, r.centerFt, r.rotationDeg) }));
}

const placedShapes = (r: PlacedBuildingRecord) => [{ name: "building", ringFt: placeRing(r.planRingFt, r.centerFt, r.rotationDeg) }, ...partsOf(r)];

function fitOf(site: PlanSite, r: PlacedBuildingRecord, ground: Ground | null): PlanFit {
  const placed = placedShapes(r);
  return checkFit(site, placed, groundUnder(ground, placed.map((p) => p.ringFt))?.slopePct ?? null);
}

/** A record as the placement a saved property keeps (and save_property's `plan`). */
function savedPlanOf(r: PlacedBuildingRecord): SavedPlan {
  const dims = r.source.kind !== "listing" && r.source.format === "dimensions" ? r.source : null;
  const xs = r.planRingFt.map((p) => p[0]);
  const ys = r.planRingFt.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const isRect = r.planRingFt.length === 4 && r.planRingFt.every(([x, y]) => (x === minX || x === maxX) && (y === minY || y === maxY));
  return {
    label: r.label,
    widthFt: r.widthFt,
    depthFt: r.depthFt,
    outline: isRect ? null : r.planRingFt,
    attachments: dims?.attachments ?? [],
    eastFt: r.centerFt.x,
    northFt: r.centerFt.y,
    turnDeg: r.rotationDeg,
    anchor: r.anchor,
  };
}

export type PlaceResult = ToolResult & { planCard?: { lookup: Record<string, unknown>; view: PlanView } };

type Answered = { record: PlacedBuildingRecord; site: PlanSite; fit: PlanFit; kept: boolean; candidates: Candidate[]; buildingsFrom: { source: string | null; vintage: string | null } | null };

const oneDp = (n: number) => Math.round(n * 10) / 10;

/** What the spot was checked against, so nobody has to draw or estimate the buildings. */
function siteAnswer(site: PlanSite, r: PlacedBuildingRecord, candidates: Candidate[]) {
  const placed = placedShapes(r);
  const near = nearestBuildingFt(site, placed);
  return {
    ...(site.buildingsKnown
      ? {
          buildingCount: site.buildings.length,
          existingBuildings: site.buildings.map((b) => ({
            id: b.id,
            ringFt: b.ringFt.map(([x, y]) => [oneDp(x), oneDp(y)] as Pt),
            distanceFt: oneDp(nearestBuildingFt({ buildings: [b] }, placed)!),
          })),
        }
      : {}),
    nearestBuildingFt: near === null ? null : oneDp(near),
    nearestLotLineFt: oneDp(nearestLotLineFt(site, placed)),
    ...(candidates.length
      ? { candidates: candidates.map((c, i) => ({ rank: i + 1, eastFt: c.center.x, northFt: c.center.y, turnDeg: c.turnDeg, reason: c.reason })) }
      : {}),
  };
}

const ROAD_FRONT_NOTE = "The street side is taken from the road map; no front is on record for this lot.";
/** Said whenever the street side was inferred, so it is never taken for a front on record. */
const roadFrontNotes = (site: PlanSite): string[] => (site.frontsSource === "osm_road" ? [ROAD_FRONT_NOTE] : []);

function answer(card: Record<string, unknown>, b: Building, parcelNodeId: string, a: Answered, extra: Record<string, unknown>): PlaceResult {
  const fromDimensions = b.format === "dimensions";
  const plan = savedPlanOf(a.record);
  const guidance =
    b.status === "to_confirm"
      ? fromDimensions
        ? "Read back the building size and each porch or patio from proposedBuilding, then ask whether that outline is right; nothing is placed until they say yes. On yes, call again with action place and the SAME footprint (add eastFt, northFt and turnDeg from spot if they moved it). "
        : "Ask whether the dashed outline is their building; nothing is placed until they say so. "
      : a.kept
        ? "The building is placed. Offer nothing else unless asked; the card moves and turns it. "
        : `Say: ${SAVE_TO_KEEP} If they say yes, call save_property with this parcelNodeId and plan = keepPlan. To try another spot, call again with action place, the same footprint, and eastFt, northFt or turnDeg. `;
  const out = {
    ...card,
    // First, so the card's three-note limit never drops it.
    proposedBuilding: { ...b, notes: [...roadFrontNotes(a.site), ...b.notes], ...(b.status === "placed" ? { kept: a.kept } : {}), parcelNodeId },
    planFitNote: PLAN_FIT_NOT_ALLOWED,
    fit: a.fit,
    ...siteAnswer(a.site, a.record, a.candidates),
    ...(a.buildingsFrom ? { buildingsFrom: a.buildingsFrom } : {}),
    spot: { eastFt: plan.eastFt, northFt: plan.northFt, turnDeg: plan.turnDeg },
    ...(a.kept ? {} : { keepPlan: plan }),
    answerGuidance:
      guidance +
      (a.candidates.length > 1 ? "Say where the drawn spot is in a few words and that there are other ranked spots in candidates. " : "") +
      "Say what fit.words says, keeping each checked and not checked item. Answer in plain sentences and always add: " +
      PLAN_FIT_NOT_ALLOWED,
    ...extra,
  };
  const view: PlanView = {
    v: 1,
    parcelId: parcelNodeId,
    anchor: a.record.anchor,
    status: b.status,
    site: a.site,
    plan,
    parts: viewParts(plan),
    kept: a.kept,
    ...(a.candidates.length
      ? { candidates: a.candidates.map((c) => ({ eastFt: c.center.x, northFt: c.center.y, turnDeg: c.turnDeg, reason: c.reason, slopePct: c.slopePct })) }
      : {}),
  };
  return { content: [{ type: "text", text: JSON.stringify(out) }], isError: false, planCard: { lookup: card, view } };
}

const clampMove = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(-MAX_MOVE_FT, Math.min(MAX_MOVE_FT, n)) : 0);
const cleanLabel = (s: unknown) => {
  const t = typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) : "";
  return t || "Your building";
};

export async function executePlaceMyPlan(args: PlaceMyPlanArgs, deps: PlaceMyPlanDeps): Promise<PlaceResult> {
  const parcelNodeId = (args.parcelNodeId ?? "").trim();
  if (!PARCEL_RE.test(parcelNodeId)) return refusal("plan_parcel_invalid", "Give the property's parcel id (for example 48485:102346).");
  const action: PlaceAction = args.action ?? "show";
  const now = deps.now ?? (() => new Date());
  const newKey = deps.newKey ?? (() => globalThis.crypto.randomUUID());
  let footprint: CheckedFootprint | null = null;
  if (args.footprint !== undefined) {
    const checked = checkFootprint(args.footprint);
    if (!checked.ok) return refusal(checked.reason, checked.message);
    footprint = checked.value;
  }
  if (args.ideas !== undefined) {
    if (!Array.isArray(args.ideas) || args.ideas.length < 1 || args.ideas.length > MAX_IDEAS) return refusal("plan_ideas_count", `Give between 1 and ${MAX_IDEAS} ideas at a time.`);
    if (action !== "show" || footprint) return refusal("plan_ideas_show_only", "A list of ideas only checks the fit. Pick one, then show or place it as a single footprint.");
  }
  const noOutline = () => refusal("plan_parcel_no_outline", "This property's outline is not on record yet, so a building cannot be placed on it.");
  // The parcel first: without its outline on record there is nothing to place the building on.
  const cardText = await deps.parcelCard(parcelNodeId).catch(() => null);
  let card: Record<string, unknown> = {};
  try {
    card = cardText ? (JSON.parse(cardText) as Record<string, unknown>) : {};
  } catch {
    card = {};
  }
  const anchor = frameAnchor(card);
  if (!anchor || !hasRing(card)) return noOutline();
  // Setbacks, street front, existing buildings and any saved placement: free. A failed read leaves the lot lines, said so.
  const context = deps.planContext ? await deps.planContext(parcelNodeId).catch(() => null) : null;
  const read = siteFor(card, context, anchor);
  if (!read) return noOutline();
  const buildingsFrom = context?.buildingsSource || context?.buildingsVintage ? { source: context.buildingsSource, vintage: context.buildingsVintage } : null;
  // Terrain and, on a lot with flood hazard, the FEMA areas: gathered here, free. Either missing is said, never assumed.
  const [ground, floodRings] = await Promise.all([
    deps.terrain ? deps.terrain(parcelNodeId, anchor, read.lot).catch(() => null) : null,
    read.flood && deps.floodRings ? deps.floodRings(anchor).catch(() => []) : [],
  ]);
  const site: PlanSite = floodRings.length ? { ...read, floodRings } : read;
  const intent = parseIntent(args.intent);

  if (args.ideas) {
    const checked = checkIdeas(args.ideas, site);
    const out = {
      ...card,
      planFitNote: PLAN_FIT_NOT_ALLOWED,
      planIdeas: {
        parcelNodeId,
        checkedAgainst: site.basis,
        notChecked: checkedWords(site),
        ideas: checked,
        ...(roadFrontNotes(site).length ? { notes: roadFrontNotes(site) } : {}),
      },
      answerGuidance:
        "Say planFitNote once, at the top. Then list the ideas in the order given: the ones that fit first, each with its reason. Say planIdeas.notChecked once. Nothing was saved or placed. " +
        "When the user picks one, call show with that idea as footprint, plus its eastFt, northFt and turnDeg.",
    };
    const ideas = checked.map((r): PlanViewIdea => {
      const idea = args.ideas!.find((i, n) => ((typeof i?.label === "string" && i.label.trim().slice(0, 80)) || `Idea ${n + 1}`) === r.label);
      const fp = idea ? checkFootprint(idea) : null;
      if (!fp?.ok) return { label: r.label, size: "", fits: null, reason: r.reason, plan: null, parts: [] };
      const spot = findSpot(site, planParts(fp.value), { ground, intent });
      const plan: SavedPlan = {
        label: r.label,
        widthFt: fp.value.widthFt,
        depthFt: fp.value.depthFt,
        outline: idea!.outline ? fp.value.ringFt : null,
        attachments: fp.value.attachments,
        eastFt: spot.center.x,
        northFt: spot.center.y,
        turnDeg: spot.turnDeg,
        anchor,
      };
      return { label: r.label, size: sizeWords(fp.value.widthFt, fp.value.depthFt), fits: r.fits, reason: r.reason, plan, parts: viewParts(plan) };
    });
    const first = ideas.find((i) => i.plan) ?? null;
    const view: PlanView = { v: 1, parcelId: parcelNodeId, anchor, status: "ideas", site, plan: first?.plan ?? null, parts: first?.parts ?? [], kept: false, ideas };
    return { content: [{ type: "text", text: JSON.stringify(out) }], isError: false, planCard: { lookup: card, view } };
  }

  const turnAsked = typeof args.turnDeg === "number" && Number.isFinite(args.turnDeg) ? args.turnDeg : undefined;
  const spotAsked = typeof args.eastFt === "number" || typeof args.northFt === "number";

  let candidates: Candidate[] = [];
  /** Where to draw it: where it was asked, else the first of the ranked places. */
  const spotFor = (parts: ReturnType<typeof planParts>): Spot & { searched: boolean } => {
    if (!spotAsked) {
      candidates = findCandidates(site, parts, { ...(turnAsked === undefined ? {} : { turnDeg: turnAsked }), intent, ground });
      return { ...(candidates[0] ?? fallbackSpot(site, parts, turnAsked)), searched: true };
    }
    return {
      center: { x: clampMove(args.eastFt), y: clampMove(args.northFt) },
      turnDeg: turnAsked ?? streetTurn(site) ?? squareTurn(site.area),
      fits: true,
      where: "none",
      turned: false,
      searched: false,
    };
  };
  let noSpot = false;
  const fitFor = (r: PlacedBuildingRecord): PlanFit => {
    const fit = fitOf(site, r, ground);
    if (!noSpot) return fit;
    const dims = r.source.kind !== "listing" && r.source.format === "dimensions" ? r.source : null;
    return { ...fit, words: `${noSpotSentence(site, r.widthFt, r.depthFt, Boolean(dims?.attachments.length), intent)} ${checkedWords(site, fit.checks)}` };
  };
  const frontNotes = () =>
    streetTurn(site) === null && turnAsked === undefined ? ["No street front is on record for this lot, so the front is drawn facing south."] : [];

  const fromFootprint = (fp: CheckedFootprint): PlacedBuildingRecord => {
    const spot = spotFor(planParts(fp));
    noSpot = spot.searched && !spot.fits;
    return buildRecord({
      parcelNodeId,
      label: cleanLabel(args.label),
      source: { format: "dimensions", widthFt: fp.widthFt, depthFt: fp.depthFt, attachments: fp.attachments, from: fp.from },
      planRingFt: fp.ringFt,
      widthFt: fp.widthFt,
      depthFt: fp.depthFt,
      areaSqFt: fp.areaSqFt,
      anchor,
      centerFt: spot.center,
      rotationDeg: spot.turnDeg,
      now: now(),
    });
  };

  /** Keeps it on the saved property, when the property is already saved. */
  const keep = async (record: PlacedBuildingRecord): Promise<boolean> =>
    Boolean(context?.propertySaved && deps.keepPlan && (await deps.keepPlan(parcelNodeId, savedPlanOf(record)).catch(() => false)));

  const placedAnswer = (record: PlacedBuildingRecord, kept: boolean, more: Record<string, unknown> = {}, view: Partial<Building> = {}) =>
    answer(card, { ...recordView(record, "placed"), ...view }, parcelNodeId, { record, site, fit: fitFor(record), kept, candidates, buildingsFrom }, { placed: true, kept, ...more });

  const unkept = async (fp: CheckedFootprint) => {
    const record = fromFootprint(fp);
    const kept = await keep(record);
    return placedAnswer(record, kept, kept ? {} : { saveOffer: SAVE_TO_KEEP });
  };

  // The placement kept on the saved property: shown or moved when no plan was given.
  const saved = !footprint && !args.file ? (context?.savedPlan ?? null) : null;
  const savedRecord = (p: SavedPlan): PlacedBuildingRecord => {
    const ringFt = viewParts(p)[0]!.ringFt;
    return buildRecord({
      parcelNodeId,
      label: p.label,
      source: { format: "dimensions", widthFt: p.widthFt, depthFt: p.depthFt, attachments: p.attachments, from: "dimensions" },
      planRingFt: ringFt,
      widthFt: p.widthFt,
      depthFt: p.depthFt,
      areaSqFt: Math.round(p.widthFt * p.depthFt),
      anchor: p.anchor ?? anchor,
      centerFt: { x: p.eastFt, y: p.northFt },
      rotationDeg: p.turnDeg,
      now: now(),
    });
  };
  const moveArgs = () => {
    const m = { eastFt: clampMove(args.eastFt), northFt: clampMove(args.northFt), turnDeg: turnAsked ?? 0 };
    return m.eastFt || m.northFt || m.turnDeg ? m : null;
  };
  const moveEmpty = () => refusal("plan_move_empty", "Say how far to move it (feet east or north) or how many degrees to turn it.");
  const fromSaved = async (p: SavedPlan): Promise<PlaceResult> => {
    if (action !== "move") return placedAnswer(savedRecord(p), true);
    const m = moveArgs();
    if (!m) return moveEmpty();
    const moved = moveRecord(savedRecord(p), m, now());
    const kept = await keep(moved);
    return placedAnswer(moved, kept, kept ? {} : { saveOffer: SAVE_TO_KEEP });
  };

  // Showing dimensions reads no room at all.
  if (footprint && action === "show") {
    const record = fromFootprint(footprint);
    return answer(card, { ...recordView(record, "to_confirm"), notes: frontNotes() }, parcelNodeId, { record, site, fit: fitFor(record), kept: false, candidates, buildingsFrom }, { placed: false });
  }
  const b1 = deps.b1;
  if (!b1) {
    if (footprint) return unkept(footprint);
    if (saved) return fromSaved(saved);
    return refusal("rooms_off", "Give your building's width and depth, or share your floor plan here, and Smart Site will put it on the lot.");
  }

  let as: string;
  let room: B1Room;
  let files: B1RoomFile[];
  try {
    as = await b1.endUser(deps.userId);
    const rooms = await lotRooms(b1, as, parcelNodeId);
    // A plan given by its dimensions never waits on a room: with none to write to, it is offered for saving.
    if (footprint && !rooms.some(isEditor)) return unkept(footprint);
    if (saved && rooms.length === 0) return fromSaved(saved);
    const picked = pickRoom(rooms, parcelNodeId, args.job);
    if (!picked.ok) return picked.result;
    room = picked.room;
    files = await b1.files(as, room.id);
  } catch (e) {
    if (saved) return fromSaved(saved);
    return b1Failure(e);
  }

  const current = files.find((f) => f.name === PLACED_BUILDING_FILE);

  if (action === "move") {
    if (!current) {
      if (saved) return fromSaved(saved);
      return refusal("plan_not_placed", "No building is placed on this lot yet. Show your plan first, then place it.");
    }
    let rec: PlacedBuildingRecord | null;
    try {
      rec = parseRecord(new TextDecoder().decode(await b1.fileBytes(as, current.id, 1024 * 1024)), parcelNodeId);
    } catch (e) {
      return b1Failure(e);
    }
    if (!rec) return refusal("plan_record_unreadable", "The placed building in this room could not be read. Place your plan again.");
    const m = moveArgs();
    if (!m) return moveEmpty();
    const moved = moveRecord(rec, m, now());
    try {
      await b1.addFile(as, room.id, PLACED_BUILDING_FILE, new TextEncoder().encode(JSON.stringify(moved)), PLACED_BUILDING_CLIENT_REF, newKey());
    } catch (e) {
      return b1Failure(e);
    }
    await keep(moved);
    return placedAnswer(moved, true, {}, { room: roomView(room) });
  }

  let record: PlacedBuildingRecord;
  let from = "";
  let notes: string[] = [];
  let idem: string;
  if (footprint) {
    record = fromFootprint(footprint);
    const shape = createHash("sha256").update(JSON.stringify([record.source, record.planRingFt])).digest("hex").slice(0, 24);
    idem = `pb:${parcelNodeId}:dim:${shape}:${record.centerFt.x}:${record.centerFt.y}:${record.rotationDeg}`;
  } else {
    const picked = pickPlanFile(files, args.file);
    if (!picked.ok) return saved ? fromSaved(saved) : picked.result;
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

    from = outline.layer ? `layer ${outline.layer}` : "the largest closed outline";
    notes = [...outline.notes.slice(0, 3), ...frontNotes()];
    const spot = spotFor([{ name: "building", ringFt: outline.ringFt }]);
    noSpot = spot.searched && !spot.fits;
    record = buildRecord({
      parcelNodeId,
      label: cleanLabel(args.label),
      source: { fileId: file.id, fileName: file.name, format: "dxf", version: Number.isFinite(file.version) ? file.version : null, sha256: file.sha256 },
      planRingFt: outline.ringFt,
      widthFt: outline.widthFt,
      depthFt: outline.depthFt,
      areaSqFt: outline.areaSqFt,
      anchor,
      centerFt: spot.center,
      rotationDeg: spot.turnDeg,
      now: now(),
    });
    idem = `pb:${parcelNodeId}:${file.id}:${file.version}:${record.centerFt.x}:${record.centerFt.y}:${record.rotationDeg}`;
  }

  if (action === "show") {
    return answer(card, { ...recordView(record, "to_confirm"), from, notes, room: roomView(room) }, parcelNodeId, { record, site, fit: fitFor(record), kept: false, candidates, buildingsFrom }, { placed: false });
  }

  // action "place": store it in the room. A retry with the same plan and position is one write (Idempotency-Key).
  try {
    await b1.addFile(as, room.id, PLACED_BUILDING_FILE, new TextEncoder().encode(JSON.stringify(record)), PLACED_BUILDING_CLIENT_REF, idem.slice(0, 200));
  } catch (e) {
    return b1Failure(e);
  }
  const view = roomView(room);
  const lotLabel = jobLotLabel(room, card);
  if (view && lotLabel && deps.saveJobLot) {
    const lot = await deps.saveJobLot(parcelNodeId, lotLabel).catch(() => null);
    if (lot) view.savedAs = lot;
  }
  await keep(record);
  return placedAnswer(record, true, {}, { from, room: view });
}

function recordView(r: PlacedBuildingRecord, status: Building["status"]): Building {
  const dims = r.source.kind !== "listing" && r.source.format === "dimensions" ? r.source : null;
  return {
    ...(dims
      ? { sizeText: sizeWords(dims.widthFt, dims.depthFt), attachments: partsOf(r).map((p) => ({ label: p.label, ringFt: p.ringFt })) }
      : {}),
    status,
    label: r.label,
    fileName: sourceName(r.source),
    format: r.source.kind === "listing" ? "listing" : r.source.format,
    from: "",
    widthFt: r.widthFt,
    depthFt: r.depthFt,
    areaSqFt: r.areaSqFt,
    ringFt: placeRing(r.planRingFt, r.centerFt, r.rotationDeg),
    notes: [],
  };
}

/**
 * The current placed building for a parcel, for export_instrument with_building: read from the same room place_my_plan picks
 * (same job rule: two jobs on the lot asks, never guesses). Null when nothing is placed.
 */
export async function readPlacedBuilding(
  b1: B1,
  userId: string,
  parcelNodeId: string,
  job?: string,
): Promise<{ ok: true; record: PlacedBuildingRecord | null } | { ok: false; result: ToolResult }> {
  const as = await b1.endUser(userId);
  const rooms = await lotRooms(b1, as, parcelNodeId);
  if (rooms.length === 0) return { ok: true, record: null };
  const picked = pickRoom(rooms, parcelNodeId, job);
  if (!picked.ok) return picked;
  const f = (await b1.files(as, picked.room.id)).find((x) => x.name === PLACED_BUILDING_FILE);
  if (!f) return { ok: true, record: null };
  return { ok: true, record: parseRecord(new TextDecoder().decode(await b1.fileBytes(as, f.id, 1024 * 1024)), parcelNodeId) };
}
