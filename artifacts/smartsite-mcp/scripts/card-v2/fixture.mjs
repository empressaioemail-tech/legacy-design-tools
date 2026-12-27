/** The open_property fixture, made from the committed 48021:32342 record (1305 Fayette St, Bastrop). No owner, no amounts. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const record = JSON.parse(fs.readFileSync(path.resolve(here, "../artifact-html-gate/records/48021-32342.json"), "utf8"));
const FT = 0.3048006096;

const { lat, lng } = record.draw.frame.anchor;
const toLonLat = ([x, y]) => [lng + (x * FT) / (111320 * Math.cos((lat * Math.PI) / 180)), lat + (y * FT) / 110920];
const ring = record.draw.ring.map(toLonLat);
ring.push(ring[0]);
const lons = ring.map((p) => p[0]);
const lats = ring.map((p) => p[1]);
const section = (id) => record.brief.sections.find((s) => s.id === id).data;
const sb = section("setbacks-envelope");
const flood = section("flood");
const ok = (label, value) => ({ label, value, state: "ok" });
const later = (label) => ({ label, value: null, state: "not_available_yet" });
const none = (label) => ({ label, value: null, state: "not_on_record" });

export const facts = [
  { group: "Parcel", rows: [ok("Address", "1305 Fayette St, Bastrop, TX 78602"), ok("County", "Bastrop County"), ok("Acres", `${record.onRecord.acreage.value.toFixed(2)} acres`), none("Land use"), ok("Parcel ID", record.parcelNodeId)] },
  { group: "Zoning", rows: [ok("District", section("zoning").district), ok("Setbacks", `Front ${sb.frontFt} ft · Side ${sb.sideFt} ft · Rear ${sb.rearFt} ft · Corner ${sb.cornerFt} ft`), later("Buildable area")] },
  { group: "Flood", rows: [ok("Zone", `FEMA zone ${flood.floodZone}`), ok("Read at", "A point on the parcel"), later("Share of lot")] },
  { group: "Drainage", rows: [later("Drainage")] },
];

export const studies = [
  { kind: "siteplan", label: "Site plan", state: "not_started", priceLabel: "[price from server]", readyAt: null },
  { kind: "feasibility", label: "Feasibility", state: "not_started", priceLabel: "[price from server]", readyAt: null },
  { kind: "flood", label: "Flood and drainage", state: "not_started", priceLabel: "[price from server]", readyAt: null },
];

export const property = {
  v: 2,
  channel: "chat",
  parcel: {
    id: record.parcelNodeId,
    address: "1305 Fayette St, Bastrop, TX 78602",
    city: "Bastrop",
    county: "Bastrop",
    acres: record.onRecord.acreage.value,
    zoning: section("zoning").district,
    center: [lng, lat],
    bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
    outline: { type: "Polygon", coordinates: [ring] },
  },
  flood: { zone: flood.floodZone, readAt: "point", share: null },
  summary: `${section("zoning").district} · ${record.onRecord.acreage.value.toFixed(2)} acres`,
  facts: facts.slice(0, 3),
  studies,
  map: {
    tiles: {
      aerial: "https://mcp.smartsite.cloud/tiles/aerial/{z}/{x}/{y}.jpg",
      parcels: "https://tiles.test.invalid/parcels/{z}/{x}/{y}.png",
      flood: null,
    },
    attribution: "© Mapbox © OpenStreetMap",
    // Stand-in shapes for the harness only (not FEMA data): a band across the lot, a floodway inside it, a 0.2% fringe.
    floodAreas: [
      { kind: "moderate", zone: "X", geometry: { type: "Polygon", coordinates: [[[lng - 0.004, lat - 0.0016], [lng + 0.004, lat - 0.0016], [lng + 0.004, lat + 0.0006], [lng - 0.004, lat + 0.0006], [lng - 0.004, lat - 0.0016]]] } },
      { kind: "high", zone: "AE", geometry: { type: "Polygon", coordinates: [[[lng - 0.004, lat - 0.0012], [lng + 0.004, lat - 0.0012], [lng + 0.004, lat + 0.0002], [lng - 0.004, lat + 0.0002], [lng - 0.004, lat - 0.0012]]] } },
      { kind: "floodway", zone: "AE", geometry: { type: "Polygon", coordinates: [[[lng - 0.004, lat - 0.0008], [lng + 0.004, lat - 0.0008], [lng + 0.004, lat - 0.0005], [lng - 0.004, lat - 0.0005], [lng - 0.004, lat - 0.0008]]] } },
    ],
  },
  account: { signedIn: true, canRun: true, creditsUrl: "https://smartsite.cloud/account/credits" },
  preview: true,
};
