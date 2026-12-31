/**
 * The free public card's data: exactly what the public parcel page shows a signed-out visitor. The page is read
 * over HTTP like any visitor would (no sign-in, no charge) and its embedded `parcel-page-data` is used, so the
 * per-source display rights applied there (no owner, no values, no unreviewed source) apply here unchanged and are
 * not restated.
 */

import type { CardV2FactGroup, CardV2Outline } from "../property-card-v2-contract.js";
import { PUBLIC_PARCEL_ID_RE, publicSiteOrigin } from "./public-parcel-url.js";
import { safeSummary, withoutWithheld } from "./withheld.js";

export type PublicCard = {
  parcelId: string;
  address: string | null;
  county: string | null;
  city: string | null;
  acres: number | null;
  zoning: string | null;
  floodZone: string | null;
  /** [lon, lat] */
  center: [number, number] | null;
  outline: CardV2Outline | null;
  facts: CardV2FactGroup[];
  summary: string;
  credits: string[];
  canonicalUrl: string;
};

export type PublicCardRead = { ok: true; card: PublicCard } | { ok: false; reason: "not_found" | "unavailable" };

type Json = Record<string, unknown>;
const rec = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Setbacks stay off the public card (ruling still open); a drainage row is study material. */
const HIDDEN = /setback|drainage/i;

export function parsePublicPage(html: string, parcelId: string): PublicCard | null {
  const m = /<script id="parcel-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  let data: Json;
  try {
    data = rec(JSON.parse(m[1]!));
  } catch {
    return null;
  }
  const card = rec(data.card);
  if (data.parcelNodeId !== parcelId) return null;
  const canonicalUrl = str(data.canonicalUrl);
  if (!canonicalUrl) return null;

  const rows: Array<{ label: string; value: string }> = [];
  for (const source of [arr(card.tiles), arr(card.groups).flatMap((g) => arr(rec(g).rows))]) {
    for (const raw of source) {
      const label = str(rec(raw).label);
      const value = str(rec(raw).value);
      if (label && value && !HIDDEN.test(label) && !rows.some((r) => r.label === label)) rows.push({ label, value });
    }
  }
  const pick = (label: string) => rows.find((r) => r.label === label)?.value ?? null;

  const address = str(card.address);
  const county = str(card.countyName)?.replace(/\s+county$/i, "") ?? null;
  const parts = (address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  const city = parts.length >= 3 ? parts[parts.length - 2]! : null;
  const acresText = /([\d,]+(?:\.\d+)?)\s*acres?/i.exec(pick("Lot") ?? pick("Acreage") ?? "")?.[1];
  const acres = acresText ? Number(acresText.replace(/,/g, "")) : null;
  const floodZone = /Zone\s+([A-Z0-9]+)/i.exec(pick("Flood") ?? "")?.[1]?.toUpperCase() ?? null;

  const map = rec(card.map);
  const c = rec(map.center);
  const lat = num(c.lat);
  const lon = num(c.lng) ?? num(c.lon);
  const geo = rec(rec(map.outline).geojson);
  const outline =
    (geo.type === "Polygon" || geo.type === "MultiPolygon") && Array.isArray(geo.coordinates)
      ? (geo as unknown as CardV2Outline)
      : null;

  return {
    parcelId,
    address,
    county,
    city,
    acres,
    zoning: pick("Zoning"),
    floodZone,
    center: lat !== null && lon !== null ? [lon, lat] : null,
    outline,
    facts: withoutWithheld([
      {
        group: "Property",
        rows: [
          { label: "Address", value: address, state: address ? "ok" : "not_on_record" },
          { label: "Parcel ID", value: parcelId, state: "ok" },
          { label: "County", value: county, state: county ? "ok" : "not_on_record" },
        ],
      },
      ...(rows.length
        ? [{ group: "Facts on record", rows: rows.map((r) => ({ ...r, state: "ok" as const })) }]
        : []),
    ]),
    summary: safeSummary(str(card.answerLine) ?? ""),
    credits: arr(data.sources).map((s) => str(rec(s).credit)).filter((s): s is string => s !== null),
    canonicalUrl,
  };
}

const CACHE_MS = 5 * 60_000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; card: PublicCard }>();

export async function readPublicCard(
  parcelId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicCardRead> {
  if (!PUBLIC_PARCEL_ID_RE.test(parcelId)) return { ok: false, reason: "not_found" };
  const hit = cache.get(parcelId);
  if (hit && Date.now() - hit.at < CACHE_MS) return { ok: true, card: hit.card };
  // The id segment decides the parcel; the page redirects these placeholder words to its canonical path.
  const url = `${publicSiteOrigin()}/tx/x/x/x-${encodeURIComponent(parcelId.replace(":", "_"))}`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: "text/html" } });
    if (res.status === 404) return { ok: false, reason: "not_found" };
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const card = parsePublicPage(await res.text(), parcelId);
    if (!card) return { ok: false, reason: "unavailable" };
    cache.delete(parcelId);
    cache.set(parcelId, { at: Date.now(), card });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return { ok: true, card };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** The public card, or null when it has none or does not answer within the wait: a lookup is not held up for it. */
export async function publicCardWithin(parcelId: string, waitMs = 5_000): Promise<PublicCard | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(done, waitMs, null);
  });
  const read = await Promise.race([readPublicCard(parcelId), late]);
  clearTimeout(timer);
  return read?.ok ? read.card : null;
}

/**
 * The acreage the public card shows (the county roll's figure, never outline area), for a free lookup that carries
 * none. Null when the public card has none.
 */
export async function publicAcres(parcelId: string, waitMs = 5_000): Promise<number | null> {
  return (await publicCardWithin(parcelId, waitMs))?.acres ?? null;
}

/** The outer ring of the largest polygon, [lon, lat]; null when there is no outline. */
export function lotRing(outline: CardV2Outline | null): [number, number][] | null {
  if (!outline) return null;
  const polys = outline.type === "Polygon" ? [outline.coordinates] : outline.coordinates;
  const area = (r: number[][]) =>
    Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]!; return s + p[0]! * q[1]! - q[0]! * p[1]!; }, 0));
  const rings = polys.map((p) => p[0]).filter((r): r is number[][] => Array.isArray(r) && r.length >= 4);
  if (!rings.length) return null;
  const best = rings.reduce((a, b) => (area(b) > area(a) ? b : a));
  return best.map((p) => [p[0]!, p[1]!] as [number, number]);
}
