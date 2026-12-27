/**
 * Property card v2, the More row: the licensed items and the public climate package.
 * Licensed items are not wired to a provider yet: with SMARTSITE_CARD_V2_DEMO_DATA on (the test app only) they answer with
 * made-up values the card labels "Demo data"; otherwise "Not available yet". Climate rows are real where Smart Site already
 * holds the fact (FEMA flood areas, the flood study's rain, soil and floor) and, with the demo switch on, labelled demo rows
 * for the public sources not built yet. Never a value for the property, never a price estimate.
 */

import type { CardV2FloodArea } from "../property-card-v2-contract.js";

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function demoDataOn(env: NodeJS.ProcessEnv = process.env): boolean {
  const s = env.SMARTSITE_CARD_V2_DEMO_DATA?.trim().toLowerCase();
  return s === "1" || s === "true";
}

const AREA = "Area trend, not a value for this property.";
/** Made up for the walkthrough; never any property's record. The card shows "Demo data" on every one. */
const DEMO: Record<string, { fields: [string, string][]; note: string | null }> = {
  title: { fields: [["Owner of record", "Demo Family Trust"], ["Held as", "Trust"], ["Owner mailing address", "Same as the property (demo)"], ["Deed recorded", "June 2011"], ["Document", "Warranty deed"]], note: null },
  liens: { fields: [["Open liens", "1"], ["Type", "Mechanic's lien"], ["Recorded", "August 2025"], ["Amount", "$12,400"]], note: null },
  foreclosure: { fields: [["Status", "No filing on record"]], note: null },
  tax: { fields: [["Assessed, 2026", "$412,000"], ["Tax, 2025", "$6,980"], ["Exemptions", "Homestead, agricultural"], ["Delinquent", "No"]], note: null },
  details: { fields: [["Land use", "Single-family house on acreage"], ["Built", "1998"], ["Living area", "2,140 sq ft"], ["Beds / baths", "3 / 2"], ["Utilities", "Well and septic"]], note: null },
  roof: { fields: [["Roof", "Metal"], ["Roof age", "About 9 years"], ["Read from", "Aerial imagery, 2026"]], note: null },
  listings: { fields: [["Active listings, this ZIP", "214"], ["Median days on market", "61"], ["Listings vs a year ago", "+18%"]], note: AREA },
  rents: { fields: [["Median rent, 3 bedrooms", "$1,950 a month"], ["Change, 12 months", "+2.1%"]], note: AREA },
  hpi: { fields: [["Change, 12 months", "−1.8%"], ["Change, 5 years", "+34%"]], note: AREA },
  market: { fields: [["Sales, last 12 months", "612"], ["Change vs a year before", "−6%"]], note: AREA },
  forecast: { fields: [["Next 12 months, area", "+1.2%"]], note: "A forecast for the area, not a value for this property." },
};

export function licensedDemo(item: string): { fields: [string, string][]; note: string | null; asOf: string } | null {
  const d = DEMO[item];
  return d ? { fields: d.fields, note: d.note, asOf: "Demo" } : null;
}

type Row = { label: string; value: string | null; status: "ok" | "demo" | "coming"; source: string | null };

function inRing(x: number, y: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function polysOf(g: CardV2FloodArea["geometry"]): [number, number][][][] {
  const c = g.coordinates as unknown;
  return g.type === "Polygon" ? [c as [number, number][][]] : (c as [number, number][][][]);
}

/** The climate groups for the card. `study` is the engine flood study when it has been paid for, else null. */
export async function climateFacts(
  study: unknown,
  demo: boolean,
  areasNear: (center: [number, number]) => Promise<CardV2FloodArea[]>,
): Promise<{ groups: { group: string; rows: Row[] }[]; note: string }> {
  const s = rec(rec(rec(study).data).study ?? study);
  const ring = arr(s.parcelRingWgs84).map((p) => [Number(arr(p)[0]), Number(arr(p)[1])] as [number, number]).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const water: Row[] = [];
  if (ring.length >= 4) {
    const cx = ring.reduce((a, p) => a + p[0], 0) / ring.length, cy = ring.reduce((a, p) => a + p[1], 0) / ring.length;
    const areas = await areasNear([cx, cy]).catch(() => null);
    if (areas) {
      // a mapped area touches the lot when any lot corner (or its middle) falls inside it
      const probes: [number, number][] = [[cx, cy], ...ring];
      const on = areas.filter((a) => polysOf(a.geometry).some((poly) => probes.some(([x, y]) => inRing(x, y, poly[0]!) && !poly.slice(1).some((h) => inRing(x, y, h)))));
      const zones = [...new Set(on.map((a) => a.zone).filter(Boolean))];
      water.push({
        label: "FEMA flood area on the lot",
        value: zones.length ? `Zone ${zones.join(", ")} on part of the lot` : areas.length ? "None mapped on the lot; mapped areas nearby" : "None mapped on or near the lot",
        status: "ok",
        source: "FEMA",
      });
    }
  }
  const curve = arr(s.rainfallCurve).map(rec);
  const r100 = curve.find((c) => num(c.returnPeriodYears) === 100);
  if (r100 && num(r100.depthInches) !== null) {
    water.push({ label: "100-year storm rain", value: `${num(r100.depthInches)} in`, status: "ok", source: s.rainfallSource === "noaa-atlas14" ? "NOAA Atlas 14" : null });
  }
  const st = rec(s.stats);
  if (typeof st.hydrologicSoilGroup === "string") {
    const g = st.hydrologicSoilGroup;
    const slow = /D/.test(g) ? "drains slowly" : /C/.test(g) ? "drains moderately slowly" : "drains well";
    water.push({ label: "Soil drainage", value: `Group ${g}, ${slow}`, status: "ok", source: "USDA soils" });
  }
  const fl = rec(rec(s.reportExtras).floor);
  if (num(fl.suggestedFt) !== null) {
    const above = num(fl.aboveLowFt);
    water.push({ label: "Suggested floor", value: `${num(fl.suggestedFt)} ft${above !== null ? `, ${above} ft above the low point` : ""}`, status: "ok", source: "Smart Site flood study" });
  }
  if (!study) water.push({ label: "Flood study", value: "Run it to fill in rain, soil and the suggested floor", status: "coming", source: null });

  const later = (label: string, demoValue: string, source: string): Row =>
    demo ? { label, value: demoValue, status: "demo", source } : { label, value: null, status: "coming", source };
  const groups = [
    { group: "Water", rows: water },
    { group: "Fire and storms", rows: [later("Wildfire likelihood", "Low", "USDA Forest Service"), later("Hail reports within 10 mi, 30 years", "41", "NOAA"), later("Tornado reports within 10 mi, 30 years", "3", "NOAA"), later("Earthquake shaking", "Very low", "USGS")] },
    { group: "Heat and ground", rows: [later("Days over 100°F a year", "12 (1991–2020)", "NOAA"), later("Design temperatures", "Heating 27°F · Cooling 99°F", "NOAA hourly, computed"), later("Energy code zone", "2A", "IECC"), later("Shrink-swell clay", "High", "USDA soils")] },
    { group: "Ahead, to 2050", rows: [later("Days over 100°F", "+15 a year (middle scenario)", "NOAA projections"), later("Heaviest rain day", "+8%", "NOAA projections")] },
  ];
  return {
    groups,
    note: demo ? "Public sources: FEMA, NOAA, USGS, USDA. Rows marked demo are made up for this test." : "Public sources: FEMA, NOAA, USGS, USDA. More rows are on the way.",
  };
}
