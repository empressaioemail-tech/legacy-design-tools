/**
 * The canonical public parcel page URL: https://smartsite.cloud/tx/{county}/{city}/{street-slug}-{fips}_{propId}
 *
 * A port of the path helper the public pages are served by (hauska-map
 * apps/property-explorer/api/_lib/parcel-page-url.ts: slugify, countySlugFromName, buildParcelPagePath,
 * cityFromSitusLine, streetFromSitusLine). One format: change it there and here together. The id segment alone decides
 * which parcel is served, and a path whose readable parts differ is redirected to the canonical one.
 */

export const PUBLIC_SITE_ORIGIN = "https://smartsite.cloud";

export function publicSiteOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return (env.SMARTSITE_PUBLIC_SITE_URL?.trim() || PUBLIC_SITE_ORIGIN).replace(/\/+$/, "");
}

/** Texas parcels only (the public pages serve FIPS 48xxx). */
export const PUBLIC_PARCEL_ID_RE = /^48\d{3}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function slugify(raw: string | null | undefined, fallback: string): string {
  const s = (raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return s || fallback;
}

function cityFromSitusLine(line: string | null | undefined): string | null {
  if (!line) return null;
  const parts = line.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const city = parts[parts.length - 2]!;
  return /^\d/.test(city) ? null : city;
}

/** Null when the id is not a Texas parcel id (there is no public page for it). */
export function publicParcelUrl(input: {
  parcelId: string;
  county: string | null;
  address: string | null;
}): string | null {
  const id = input.parcelId.trim();
  if (!PUBLIC_PARCEL_ID_RE.test(id)) return null;
  const county = slugify((input.county ?? "").trim().replace(/\s+county$/i, ""), "texas");
  const city = slugify(cityFromSitusLine(input.address), "other");
  const street = slugify(input.address?.split(",")[0]?.trim(), "parcel");
  return `${publicSiteOrigin()}/tx/${county}/${city}/${street}-${id.replace(":", "_")}`;
}
