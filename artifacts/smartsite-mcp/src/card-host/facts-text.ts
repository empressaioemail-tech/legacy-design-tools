/** The card as short plain text (Accept: text/plain). Naevus reads it once when it seals an envelope. */

import type { PublicCard } from "./public-card.js";

export const CARD_TEXT_MAX_BYTES = 8 * 1024;

export type StudyHeadline = {
  storms: { years: number; inches: number; deepestFt: number; pondedSqFt: number }[];
  floorFt: number | null;
  catchmentAcres: number | null;
};

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function cardFactsText(card: PublicCard, study: StudyHeadline | null): string {
  const lines = [
    "Smart Site property card",
    `Address: ${card.address ?? "not on record"}`,
    `County: ${card.county ?? "not on record"}`,
    `Acres: ${card.acres ?? "not on record"}`,
    `Zoning: ${card.zoning ?? "not published on the public card"}`,
    `FEMA flood zone: ${card.floodZone ?? "not on record"}`,
    `Public page: ${card.canonicalUrl}`,
  ];
  const listed = new Set(["Address", "County", "Zoning", "Parcel ID"]);
  const facts = card.facts.flatMap((g) => g.rows).filter((r) => r.value && !listed.has(r.label));
  lines.push(`Parcel ID: ${card.parcelId}`);
  if (facts.length) lines.push("", "Public facts:", ...facts.map((r) => `- ${r.label}: ${r.value}`));
  if (study) {
    lines.push("", "Flood and drainage study (shared by the owner):");
    for (const s of study.storms) {
      lines.push(`- ${s.years}-year storm, ${s.inches} in of rain: water stands on ${s.pondedSqFt} sq ft, up to ${s.deepestFt} ft deep`);
    }
    if (study.floorFt !== null) lines.push(`- Suggested floor: ${study.floorFt} ft`);
    if (study.catchmentAcres !== null) lines.push(`- Land draining through the lot: ${study.catchmentAcres} acres`);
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
