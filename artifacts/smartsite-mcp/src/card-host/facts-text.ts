/** The card as short plain text (Accept: text/plain). Naevus reads it once when it seals an envelope. */

import type { FloodReading } from "../flood-reading.js";
import type { CardV2FactGroup } from "../property-card-v2-contract.js";
import { fullValue, withFullRead } from "./full-read.js";
import type { PublicCard } from "./public-card.js";

export const CARD_TEXT_MAX_BYTES = 8 * 1024;

export type StudyHeadline = {
  storms: { years: number; inches: number; deepestFt: number; pondedSqFt: number }[];
  floorFt: number | null;
  catchmentAcres: number | null;
  /** FEMA and the rain study said apart, with what the concern rating rests on. */
  reading?: FloodReading | null;
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function cardFactsText(card: PublicCard, study: StudyHeadline | null, fullRead: CardV2FactGroup[] | null = null): string {
  // With the full read, the header states its zoning and flood zone, so neither is listed again below.
  const zoning = fullRead
    ? (fullValue(fullRead, "Zoning") ?? card.zoning ?? "not on record")
    : (card.zoning ?? "not published on the public card");
  const floodZone = (fullRead && fullValue(fullRead, "Flood zone")?.replace(/^Zone (\S+)$/, "$1")) || card.floodZone;
  const lines = [
    "Smart Site property card",
    `Address: ${card.address ?? "not on record"}`,
    `County: ${card.county ?? "not on record"}`,
    `Acres: ${card.acres ?? "not on record"}`,
    `Zoning: ${zoning}`,
    `FEMA flood zone: ${floodZone ?? "not on record"}`,
    `Public page: ${card.canonicalUrl}`,
  ];
  const listed = new Set(["Address", "County", "Zoning", "Parcel ID"]);
  if (fullRead) {
    listed.add("Flood zone");
    if (floodZone) listed.add("Flood");
  }
  // The public lot row only repeats the Acres line.
  const repeatsAcres = (r: { label: string; value: string | null }) =>
    fullRead !== null && card.acres !== null && (r.label === "Lot" || r.label === "Acreage") && /^[\d.,]+ acres?$/i.test(r.value ?? "");
  const merged = fullRead ? withFullRead(card.facts, fullRead) : card.facts;
  const fromFull = new Set<CardV2FactGroup["rows"][number]>(fullRead?.flatMap((g) => g.rows) ?? []);
  const rows = merged.flatMap((g) => g.rows).filter((r) => r.value && !listed.has(r.label));
  const facts = rows.filter((r) => !fromFull.has(r) && !repeatsAcres(r));
  lines.push(`Parcel ID: ${card.parcelId}`);
  if (facts.length) lines.push("", "Public facts:", ...facts.map((r) => `- ${r.label}: ${r.value}`));
  const shared = rows.filter((r) => fromFull.has(r));
  if (shared.length) lines.push("", "Full record:", ...shared.map((r) => `- ${r.label}: ${r.value}`));
  if (study) {
    lines.push("", "Flood and drainage study:");
    if (study.reading) lines.push(`- ${study.reading.fema}`);
    if (study.reading?.rainStudy) lines.push(`- ${study.reading.rainStudy}`);
    if (study.reading?.rating) lines.push(`- ${study.reading.rating}`);
    for (const s of study.storms) {
      lines.push(`- ${s.years}-year storm, ${s.inches} in of rain: water stands on ${s.pondedSqFt} sq ft, up to ${s.deepestFt} ft deep`);
    }
    if (study.floorFt !== null) lines.push(`- Suggested floor: ${study.floorFt} ft`);
    if (study.catchmentAcres !== null) lines.push(`- Land draining onto the lot: ${study.catchmentAcres} acres`);
  }
  if (card.credits.length) lines.push("", ...card.credits);
  lines.push("Derived from public records. Not a boundary survey and not for the legal record.");
  return capBytes(lines.map(oneLine).join("\n") + "\n", CARD_TEXT_MAX_BYTES);
}

/** Cut at a line end so the answer never exceeds the cap. */
export function capBytes(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  const mark = "(cut to the size limit)\n";
  let out = "";
  let size = Buffer.byteLength(mark);
  for (const line of text.split("\n")) {
    const add = Buffer.byteLength(line + "\n");
    if (size + add > max) break;
    out += line + "\n";
    size += add;
  }
  return out + mark;
}
