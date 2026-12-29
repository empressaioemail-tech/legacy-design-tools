/**
 * Pure shaping for property card v2: what the free lookup and the full read already carry, put into the card
 * contract. Nothing here reads, charges or computes a fact. The one conversion is geometric: the draw frame's ring
 * (feet east / north of the anchor) into longitude / latitude.
 */

import {
  CREDIT_ACTIONS,
  creditsFor,
  formatCredits,
  REPORT_KIND_ACTION,
} from "@workspace/db/smartsite-credits";

import {
  COUNTY_BY_FIPS,
  floodMixHeadline,
  landUseCustomerName,
  ownerDisplayFrom,
  US_SURVEY_FOOT_M,
} from "../card/panel-lib.js";
import type { HomeScore } from "../home-score/home-score.js";
import { withZoningDate } from "../zoning-date.js";
import { publicParcelUrl } from "../card-host/public-parcel-url.js";
import type {
  CardV2FactGroup,
  CardV2FactState,
  CardV2Outline,
  CardV2Payload,
  CardV2ReportChunk,
  CardV2Study,
  CardV2StudyKind,
  CardV2StudyState,
} from "../property-card-v2-contract.js";

export const STUDY_KINDS: readonly CardV2StudyKind[] = ["siteplan", "feasibility", "flood"];

/** 672 KiB of PDF is 896 KiB of base64 (under 900 KB), and a multiple of 3. */
export const REPORT_CHUNK_BYTES = 672 * 1024;

export const MAP_ATTRIBUTION = "© Mapbox © OpenStreetMap © Maxar";

type Json = Record<string, unknown>;

export function rec(v: unknown): Json {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function tidy(v: string | null): string | null {
  return v ? v.replace(/\s+/g, " ").replace(/\s+,/g, ",").trim() : null;
}

/** The catalog's own words and price, never typed here. */
export function study(
  kind: CardV2StudyKind,
  state: CardV2StudyState,
  opts: { paid?: boolean; readyAt?: string | null } = {},
): CardV2Study {
  const action = REPORT_KIND_ACTION[kind]!;
  return {
    kind,
    label: CREDIT_ACTIONS[action].label,
    state,
    priceLabel: opts.paid ? null : formatCredits(creditsFor(action)),
    readyAt: state === "ready" ? (opts.readyAt ?? null) : null,
  };
}

/** Ring in the draw frame (feet, x east, y north of the anchor) to a closed lon/lat polygon. */
export function outlineFromDraw(draw: unknown, anchor: { lat: number; lon: number } | null): CardV2Outline | null {
  const d = rec(draw);
  const frame = rec(d.frame);
  if (!anchor || frame.units !== "ft") return null;
  const ring = Array.isArray(d.ring) ? d.ring : [];
  if (ring.length < 3) return null;
  const perLat = 111_320;
  const perLon = perLat * Math.cos((anchor.lat * Math.PI) / 180);
  const out: number[][] = [];
  for (const p of ring) {
    const x = Array.isArray(p) ? num(p[0]) : null;
    const y = Array.isArray(p) ? num(p[1]) : null;
    if (x === null || y === null) return null;
    out.push([round6(anchor.lon + (x * US_SURVEY_FOOT_M) / perLon), round6(anchor.lat + (y * US_SURVEY_FOOT_M) / perLat)]);
  }
  const first = out[0]!;
  const last = out[out.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) out.push([first[0]!, first[1]!]);
  return { type: "Polygon", coordinates: [out] };
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

export function anchorOf(body: Json): { lat: number; lon: number } | null {
  for (const a of [rec(body.anchor), rec(rec(rec(body.draw).frame).anchor)]) {
    const lat = num(a.lat);
    const lon = num(a.lon) ?? num(a.lng);
    if (lat !== null && lon !== null && lat !== 0 && lon !== 0) return { lat, lon };
  }
  return null;
}

export function bboxOf(outline: CardV2Outline | null, center: [number, number] | null): [number, number, number, number] | null {
  const points =
    outline?.type === "Polygon" ? outline.coordinates.flat() : outline?.type === "MultiPolygon" ? outline.coordinates.flat(2) : [];
  if (points.length === 0) {
    if (!center) return null;
    return [round6(center[0] - 0.001), round6(center[1] - 0.001), round6(center[0] + 0.001), round6(center[1] + 0.001)];
  }
  const xs = points.map((p) => p[0]!);
  const ys = points.map((p) => p[1]!);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** The free lookup's flood word ("Zone AE", "Mostly Zone X; ..."). It states no share number and no read method. */
export function floodFromValue(value: unknown): CardV2Payload["flood"] {
  const text = str(value);
  const m = text ? /Zone\s+([A-Z0-9]+)/i.exec(text) : null;
  return {
    zone: m ? m[1]!.toUpperCase() : null,
    readAt: text && /^(Mostly|Largest share)\b/i.test(text) ? "area" : null,
    share: null,
  };
}

function cityOf(address: string | null): string | null {
  if (!address) return null;
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3 || !/^TX\b/i.test(parts[parts.length - 1]!)) return null;
  return parts[parts.length - 2]!;
}

export function countyOfId(id: string): string | null {
  return COUNTY_BY_FIPS[id.slice(0, 5)] ?? null;
}

type Row = CardV2FactGroup["rows"][number];

function row(label: string, value: unknown, missing: CardV2FactState = "not_on_record"): Row {
  const v = typeof value === "number" && Number.isFinite(value) ? String(value) : str(value);
  return v === null ? { label, value: null, state: missing } : { label, value: v, state: "ok" };
}

/** A free-lookup rail state word to a row: the value when the lookup carries it. */
function railRow(label: string, rail: unknown, value: unknown, presentNoValue: CardV2FactState): Row {
  const v = str(value);
  if (v) return { label, value: v, state: "ok" };
  if (rail === "present") {
    return presentNoValue === "ok" ? { label, value: "On record", state: "ok" } : { label, value: null, state: presentNoValue };
  }
  return { label, value: null, state: typeof rail === "string" && rail.startsWith("absent") ? "not_on_record" : "not_available_yet" };
}

/** The facts the free lookup already carries, nothing more. */
export function freeFacts(body: Json, id: string, address: string | null, acres: number | null = null): CardV2FactGroup[] {
  const values = rec(body.values);
  return [
    {
      group: "Property",
      rows: [row("Address", address), row("Parcel ID", id), row("County", countyOfId(id), "not_available_yet")],
    },
    {
      group: "Land",
      rows: [
        ...(acres === null ? [] : [row("Acreage", `${acres.toFixed(2)} acres`)]),
        railRow("Zoning", body.zoning, values.zoning ?? values.zoningNote, "ok"),
        railRow("Land use", body.landUse, values.landUse, "not_on_record"),
        railRow("Flood", body.flood, values.flood, "ok"),
        railRow("Setbacks and envelope", body.envelope, values.setbacksNote, "not_available_yet"),
        railRow("Drainage", body.drainage, null, "not_available_yet"),
      ],
    },
  ];
}

export const DRAINAGE_IN_STUDY = "Not read separately. See the Flood and Drainage study";

/**
 * Drainage is not read on its own. Once the flood study is ready (or paid for), the row points to it instead of
 * reading "Not available yet" beside a ready study.
 */
export function withDrainageFromStudy(facts: CardV2FactGroup[], studies: CardV2Study[]): CardV2FactGroup[] {
  const flood = studies.find((s) => s.kind === "flood");
  if (!flood || !(flood.state === "ready" || flood.priceLabel === null)) return facts;
  return facts.map((g) => ({
    group: g.group,
    rows: g.rows.map((r) => (r.label === "Drainage" && r.value === null ? { label: r.label, value: DRAINAGE_IN_STUDY, state: "ok" as const } : r)),
  }));
}

export function buildCardPayload(input: {
  body: Json;
  hit: Json;
  id: string;
  studies: CardV2Study[];
  account: CardV2Payload["account"];
  tiles: CardV2Payload["map"]["tiles"];
  floodAreas?: NonNullable<CardV2Payload["map"]["floodAreas"]>;
  preview: boolean;
}): CardV2Payload {
  const { body, hit, id } = input;
  const values = rec(body.values);
  const address = tidy(str(hit.situsAddress) ?? str(body.label) ?? str(rec(body.draw).label) ?? str(hit.label));
  const anchor = anchorOf(body);
  const center: [number, number] | null = anchor ? [anchor.lon, anchor.lat] : null;
  const outline = outlineFromDraw(body.draw, anchor);
  const zoning = str(values.zoning);
  // find_parcel puts the public card's acreage on the hit; never computed from the outline.
  const acres = num(rec(body.acreage).value) ?? num(body.acres) ?? num(hit.acres);
  const county = countyOfId(id);
  const summary =
    [zoning, acres !== null ? `${acres.toFixed(2)} acres` : null].filter(Boolean).join(" · ") ||
    (county ? `${county} County` : id);
  return {
    v: 2,
    parcel: { id, address, city: cityOf(address), county, acres, zoning, center, bbox: bboxOf(outline, center), outline },
    flood: floodFromValue(values.flood),
    summary,
    facts: withDrainageFromStudy(freeFacts(body, id, address, acres), input.studies),
    studies: input.studies,
    map: { tiles: input.tiles, attribution: MAP_ATTRIBUTION, floodAreas: input.floodAreas ?? [] },
    account: input.account,
    preview: input.preview,
    channel: "chat",
    shareUrl: publicParcelUrl({ parcelId: id, county, address }),
  };
}

function dispositionState(d: unknown): CardV2FactState {
  return typeof d === "string" && (d === "present" || d.startsWith("absent")) ? "not_on_record" : "not_available_yet";
}

/** A `{ state: "present"|"absent"|..., }` fact: its value, else why there is none. */
function factRow(label: string, fact: unknown, value: unknown): Row {
  const f = rec(fact);
  const missing: CardV2FactState = f.state === "absent" || f.state === "present" ? "not_on_record" : "not_available_yet";
  return row(label, f.state === "present" || f.state === undefined ? value : null, missing);
}

function feet(v: unknown): string | null {
  const n = num(v);
  return n === null ? null : `${n} ft`;
}

function dollars(v: unknown): string | null {
  const n = num(v);
  return n === null ? null : `$${Math.round(n).toLocaleString("en-US")}`;
}

/** Groups from the full read (get_smart_site depth node). Reason strings from the record are never passed on. */
export function fullFacts(data: Json): { facts: CardV2FactGroup[]; acres: number | null } {
  const onRecord = rec(data.onRecord);
  const sections = Array.isArray(rec(data.brief).sections) ? (rec(data.brief).sections as Json[]) : [];
  const section = (id: string) => rec(sections.find((s) => s.id === id));
  const present = (id: string) => (section(id).disposition === "present" ? rec(section(id).data) : {});
  const missing = (id: string) => dispositionState(section(id).disposition);

  const acres = num(rec(onRecord.acreage).value);
  const zoning = present("zoning");
  const setbacks = present("setbacks-envelope");
  const flood = present("flood");
  const landUse = present("land-use");
  const city = rec(data.cityLimitsFact);
  const cityName = str(city.cityName);
  const cityWords =
    city.status === "incorporated"
      ? `Inside ${cityName ?? "city"} city limits`
      : city.status
        ? "Outside city limits"
        : cityName;
  const structural = rec(data.structuralFact);
  const cad = rec(onRecord.cadRoll);
  const living = rec(cad.livingAreaSqft);
  const label = tidy(str(rec(data.draw).label));
  // The one-door facts: an unzoned county and a whole-lot envelope are answers, not missing figures (as site facts says).
  const door = rec(data.facts);
  const notZoned = rec(section("zoning").oneDoor).state === "not-applicable" || rec(door.zoningDistrict).state === "not-applicable";
  const wholeLot =
    setbacks.envelopeBasis === "whole_lot_no_setbacks_on_record" || rec(door.envelopeBasis).value === "whole_lot_no_setbacks_on_record";

  const groups: CardV2FactGroup[] = [
    {
      group: "Property",
      rows: [
        row("Address", label),
        row("Parcel ID", str(data.parcelNodeId) ?? str(rec(data.draw).node)),
        row("County", onRecord.countyName, "not_available_yet"),
        row("Acreage", acres === null ? null : `${acres.toFixed(2)} acres`, "not_available_yet"),
        row("City limits", cityWords, "not_available_yet"),
      ],
    },
    {
      group: "Zoning and setbacks",
      rows: [
        row("Zoning", str(zoning.district) ? withZoningDate(str(zoning.district)!, zoning) : notZoned ? "Does not apply: the county does not zone" : null, missing("zoning")),
        // No setbacks on record: the envelope is the whole lot, said once instead of four empty rows.
        ...(wholeLot
          ? [row("Setbacks", notZoned ? "Does not apply: the county does not zone. Whole lot: no setbacks on record" : "Not judged. Whole lot: no setbacks on record")]
          : [
              row("Front setback", feet(setbacks.frontFt), missing("setbacks-envelope")),
              row("Side setback", feet(setbacks.sideFt), missing("setbacks-envelope")),
              row("Rear setback", feet(setbacks.rearFt), missing("setbacks-envelope")),
              row("Corner setback", feet(setbacks.cornerFt), missing("setbacks-envelope")),
            ]),
        factRow("Max height", data.maxHeightFtFact, feet(rec(data.maxHeightFtFact).feet)),
        row("Land use", landUseCustomerName(landUse), missing("land-use")),
      ],
    },
    {
      group: "Flood and drainage",
      rows: [
        row("Flood zone", floodMixHeadline(flood) ?? (str(flood.floodZone) ? `Zone ${flood.floodZone}` : null), missing("flood")),
        row("Floodway", typeof flood.floodway === "boolean" ? (flood.floodway ? "Yes" : "No") : null, missing("flood")),
        row("Base flood elevation", feet(flood.baseFloodElevation), missing("flood")),
        row("Read at", flood.method === "point-on-surface" ? "A point on the parcel" : null, "not_available_yet"),
        row("Drainage", null, missing("drainage")),
      ],
    },
  ];

  const utility = rec(data.utilityServiceFact);
  groups.push({
    group: "Utilities",
    rows: (["water", "sewer", "electric"] as const).map((k) =>
      factRow(k[0]!.toUpperCase() + k.slice(1), utility, str(rec(utility[k]).utility)),
    ),
  });

  groups.push({
    group: "Structure and district",
    rows: [
      row("Year built", structural.yearBuilt, "not_available_yet"),
      factRow("Living area", living, num(living.v) === null ? null : `${num(living.v)} sq ft`),
      factRow("School district", data.schoolDistrictFact, str(rec(data.schoolDistrictFact).districtName)),
    ],
  });

  groups.push({
    group: "County appraisal",
    rows: (
      [
        ["Market value", "marketValue"],
        ["Assessed value", "assessedValue"],
        ["Land value", "landValue"],
        ["Improvement value", "improvementValue"],
      ] as const
    ).map(([name, key]) => factRow(name, cad[key], dollars(rec(cad[key]).v))),
  });

  const owner = ownerDisplayFrom(data.ownerFact);
  const ownerMissing: CardV2FactState = rec(data.ownerFact).state === "absent" ? "not_on_record" : "not_available_yet";
  groups.push({
    group: "Owner",
    rows: [
      row("Owner of record", owner?.kind === "present" ? owner.name : null, ownerMissing),
      row("Mailing address", owner?.kind === "present" ? owner.mailingAddress : null, ownerMissing),
    ],
  });

  // Present only when SS_HOME_SCORE put it on the read.
  if (data.homeScore) groups.push(homeGroup(data.homeScore as HomeScore));

  return { facts: groups, acres };
}

function homeGroup(home: HomeScore): CardV2FactGroup {
  const missing: CardV2FactState = home.status === "not_on_record" ? "not_on_record" : "ok";
  const smallLot = home.smallLot ? (home.smallLot.qualifies ? "Meets the lot size" : "Does not apply at this lot size") : null;
  const room = home.adu?.groundRoomSqFt;
  return {
    group: "Austin HOME",
    rows: [
      row("Homes allowed", home.headline ?? home.reasons[0], missing),
      ...(smallLot ? [row("Small-lot path", smallLot)] : []),
      ...(home.adu && home.adu.status !== "not_applicable"
        ? [row("Ground room to build", typeof room === "number" ? `About ${room.toLocaleString("en-US")} sq ft` : null)]
        : []),
      row("Before you build", home.disclaimer),
    ],
  };
}

export function chunkPdf(
  bytes: Buffer,
  offset: number,
  meta: { parcelId: string; kind: CardV2StudyKind; fileName: string; url: string | null; expectedSha256?: string },
): CardV2ReportChunk {
  const start = Math.min(Math.max(0, Math.trunc(offset)), bytes.length);
  const end = Math.min(start + REPORT_CHUNK_BYTES, bytes.length);
  return {
    parcelId: meta.parcelId,
    kind: meta.kind,
    mime: "application/pdf",
    base64: bytes.subarray(start, end).toString("base64"),
    offset: start,
    total: bytes.length,
    next: end < bytes.length ? end : null,
    fileName: meta.fileName,
    url: meta.url,
    ...(meta.expectedSha256 ? { expectedSha256: meta.expectedSha256 } : {}),
  };
}
