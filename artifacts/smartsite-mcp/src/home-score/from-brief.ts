/**
 * The score's inputs, read from the full-read record get_smart_site already holds, in either of its two shapes:
 * the one-door `facts` map, or the typed legacy facts. Nothing here reads, charges or estimates a fact; the one
 * computation is the ground area of the building outlines on the record.
 */
import { homeScore, homeScoreEnabled, type HomeScore, type HomeScoreInput } from "./home-score.js";

type Json = Record<string, unknown>;

const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const SQFT_PER_SQM = 10.7639104;
const M_PER_DEG = 111_320;

/** Outer ring less holes, lon/lat, on a local flat frame. Null when any ring is unreadable. */
function polygonSqFt(geometry: unknown): number | null {
  const g = rec(geometry);
  if (g.type !== "Polygon" || !Array.isArray(g.coordinates) || g.coordinates.length === 0) return null;
  let total = 0;
  for (const [i, ring] of g.coordinates.entries()) {
    if (!Array.isArray(ring) || ring.length < 4) return null;
    const pts: Array<[number, number]> = [];
    for (const p of ring) {
      const lon = Array.isArray(p) ? num(p[0]) : null;
      const lat = Array.isArray(p) ? num(p[1]) : null;
      if (lon === null || lat === null) return null;
      pts.push([lon, lat]);
    }
    const [lon0, lat0] = pts[0]!;
    const perLon = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
    let twice = 0;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k]!;
      const b = pts[(k + 1) % pts.length]!;
      twice += (a[0] - lon0) * perLon * ((b[1] - lat0) * M_PER_DEG) - (b[0] - lon0) * perLon * ((a[1] - lat0) * M_PER_DEG);
    }
    const area = Math.abs(twice) / 2;
    total += i === 0 ? area : -area;
  }
  return total > 0 ? total * SQFT_PER_SQM : null;
}

/** Every building's ground area summed; null when there is none on record or any one has no outline. */
function footprintSqFt(value: unknown): number | null {
  const v = rec(value);
  const items = Array.isArray(value) ? value : Array.isArray(v.footprints) ? v.footprints : v.footprintGeometry ? [v] : [];
  if (items.length === 0) return null;
  let total = 0;
  for (const item of items) {
    const area = polygonSqFt(rec(item).footprintGeometry);
    if (area === null) return null;
    total += area;
  }
  return total;
}

function isSplit(...holders: unknown[]): boolean {
  return holders.some((h) => rec(rec(h).areaShare).split === true);
}

function fromOneDoor(facts: Json): HomeScoreInput {
  const value = (rail: string): unknown => (rec(facts[rail]).state === "value" ? rec(facts[rail]).value : null);
  const city = rec(facts.cityLimits);
  const cityName = str(value("cityLimits")) ?? str(rec(value("cityLimits")).cityName);
  const etj = str(value("etjStatus")) ?? str(rec(value("etjStatus")).status);
  const jurisdiction: HomeScoreInput["jurisdiction"] =
    cityName && etj !== "present"
      ? { state: "in_city", city: cityName, split: isSplit(city.value, city.detail) }
      : !cityName && city.state === "not-on-record"
        ? { state: "outside_city", city: null }
        : { state: "unknown", city: null };
  return {
    zoningCode: str(value("zoningDistrict")) ?? str(rec(value("zoningDistrict")).district),
    zoningJurisdictionKey: str(value("zoningJurisdictionKey")),
    jurisdiction,
    lotAreaSqFt: num(value("parcelAreaSqFt")) ?? num(rec(value("parcelAreaSqFt")).sqFt),
    existingFootprintSqFt: footprintSqFt(value("buildingFootprint")),
  };
}

function fromTypedFacts(data: Json): HomeScoreInput {
  const city = rec(data.cityLimitsFact);
  const sections = Array.isArray(rec(data.brief).sections) ? (rec(data.brief).sections as unknown[]) : [];
  const zoning = sections.map(rec).find((s) => s.id === "zoning");
  const district = zoning?.disposition === "present" ? rec(zoning.data) : {};
  const area = rec(data.parcelAreaSqFtFact);
  const buildings = rec(data.buildingFootprintFact);
  return {
    zoningCode: str(district.district),
    zoningJurisdictionKey: str(district.jurisdictionKey),
    jurisdiction:
      city.status === "incorporated"
        ? { state: "in_city", city: str(city.cityName), split: isSplit(city) }
        : city.status === "unincorporated"
          ? { state: "outside_city", city: null }
          : { state: "unknown", city: null },
    lotAreaSqFt: area.state === "present" ? num(area.sqFt) : null,
    existingFootprintSqFt: buildings.state === "present" ? footprintSqFt(buildings) : null,
  };
}

export function homeScoreFromBrief(data: Json): HomeScore {
  return homeScore(data.oneDoorMode === "on" ? fromOneDoor(rec(data.facts)) : fromTypedFacts(data));
}

/**
 * Adds `homeScore` to each full-read property in `outText`, computed from the same property in `sourceText` (the
 * record before any trimming). Switch off, a stub row, or unreadable text: `outText` is returned exactly as given.
 */
export function attachHomeScore(outText: string, sourceText: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!homeScoreEnabled(env)) return outText;
  try {
    const out = JSON.parse(outText) as Json;
    const source = JSON.parse(sourceText) as Json;
    if (Array.isArray(out.parcels)) {
      const byId = new Map((Array.isArray(source.parcels) ? source.parcels : []).map((p) => [rec(p).parcelNodeId, rec(p)]));
      const parcels = out.parcels.map((row) => {
        const from = byId.get(rec(row).parcelNodeId);
        return rec(row).brief && from?.brief ? { ...rec(row), homeScore: homeScoreFromBrief(from) } : row;
      });
      return JSON.stringify({ ...out, parcels });
    }
    return source.brief ? JSON.stringify({ ...out, homeScore: homeScoreFromBrief(source) }) : outText;
  } catch {
    return outText;
  }
}
