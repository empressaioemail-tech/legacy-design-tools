/**
 * The full read on a share-key card (Nick, 12-27: "Add full read, public only").
 *
 * A link carries it only when its creator had paid for that property's full read, and only while that payment is
 * still inside the 30-day window. Reading for a link never charges: the charge is a separate call (credits.ts).
 *
 * WHITELIST. Only the rows named in CARRIED reach a link, from the county, city and utility records the full read
 * already holds. Never a licensed item (those are served by their own tools, never by this read), never the owner's
 * mailing address, never a sale price, and never an owner name the record withholds.
 */

import { LOOKUP_WINDOW_DAYS, REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";

import { ownerDisplayFrom, ownerDisplayFromOneDoor } from "../card/panel-lib.js";
import { cortexFetch, loadCortexClientConfig } from "../cortex-client.js";
import { customerizePayload } from "../customer-payload.js";
import type { CardV2FactGroup } from "../property-card-v2-contract.js";
import { fullFacts, rec } from "../property-card-v2/shape.js";
import { normalizeGetSmartSiteResponseText } from "../tool-honesty.js";

const READ_TIMEOUT_MS = 8_000;

/** Every row a link may carry, by group. A row the full read gains later is not carried until it is added here. */
export const CARRIED: Readonly<Record<string, readonly string[]>> = {
  Property: ["City limits"],
  "Zoning and setbacks": ["Zoning", "Setbacks", "Front setback", "Side setback", "Rear setback", "Corner setback", "Max height", "Land use"],
  "Flood and drainage": ["Flood zone", "Floodway", "Base flood elevation", "Read at", "Drainage"],
  Utilities: ["Water", "Sewer", "Electric"],
  "Structure and district": ["Year built", "Living area", "School district"],
  "County appraisal": ["Market value", "Assessed value", "Land value", "Improvement value"],
};

/** The owner's name as the record publishes it, or null. The one-door reader's answer wins when it is on. */
function publishedOwnerName(data: Record<string, unknown>): string | null {
  if (data.oneDoorMode === "on") {
    const shown = ownerDisplayFromOneDoor(rec(data.facts).owner);
    return shown?.kind === "present" && shown.name ? shown.name : null;
  }
  const fact = rec(data.ownerFact);
  const shown = ownerDisplayFrom(fact);
  return shown?.kind === "present" && typeof fact.ownerName === "string" && fact.ownerName.trim() ? shown.name : null;
}

/** The carried groups from a full read record (already in customer words). */
export function carriedFacts(data: Record<string, unknown>): CardV2FactGroup[] {
  const groups = fullFacts(data)
    .facts.map((g) => ({ group: g.group, rows: g.rows.filter((r) => CARRIED[g.group]?.includes(r.label)) }))
    .filter((g) => g.rows.length > 0);
  const owner = publishedOwnerName(data);
  return owner ? [...groups, { group: "Owner", rows: [{ label: "Owner of record", value: owner, state: "ok" }] }] : groups;
}

/**
 * Is this property's full read paid for now? The ledger's definition (a lookup, or a report run that opened it, inside
 * the window and not given back), read from the account's own activity list (newest 200). False when it cannot be
 * read, so a doubt never shows more. An operator account is never charged, so it counts as paid, as on the card.
 */
export async function fullReadPaid(userId: string, devRole: boolean, parcelId: string): Promise<boolean> {
  if (devRole) return true;
  const config = loadCortexClientConfig();
  if (!config) return false;
  try {
    const res = await cortexFetch(config, "/api/property-explorer/v1/credits/activity", { userId, timeoutMs: READ_TIMEOUT_MS });
    if (!res.ok) return false;
    const entries = rec(await res.json()).entries;
    if (!Array.isArray(entries)) return false;
    const opening = new Set<string>(["lookup", ...Object.values(REPORT_KIND_ACTION)]);
    const net = new Map<string, number>();
    for (const raw of entries) {
      const e = rec(raw);
      if (e.parcelNodeId !== parcelId || typeof e.action !== "string" || !opening.has(e.action) || typeof e.credits !== "number") continue;
      const at = Date.parse(String(e.at));
      if (!Number.isFinite(at) || Date.now() - at > LOOKUP_WINDOW_DAYS * 86_400_000) continue;
      net.set(e.action, (net.get(e.action) ?? 0) + e.credits);
    }
    return [...net.values()].some((v) => v < 0);
  } catch {
    return false;
  }
}

/** The facts for a link whose creator has the full read now; null serves the public card. Never charges, never throws. */
export async function sharedFullRead(
  ownerUserId: string,
  parcelId: string,
  isOperator: (userId: string) => Promise<boolean>,
): Promise<CardV2FactGroup[] | null> {
  try {
    if (!(await fullReadPaid(ownerUserId, await isOperator(ownerUserId), parcelId))) return null;
    const config = loadCortexClientConfig();
    if (!config) return null;
    const res = await cortexFetch(config, "/api/property-explorer/v1/research/brief", {
      method: "POST",
      userId: ownerUserId,
      body: JSON.stringify({ parcelNodeId: parcelId }),
      timeoutMs: READ_TIMEOUT_MS,
    });
    if (!res.ok) return null;
    const data = customerizePayload(rec(JSON.parse(normalizeGetSmartSiteResponseText(await res.text(), "single-node", true))));
    if (!data.brief || data.parcelNodeId !== parcelId) return null;
    return carriedFacts(data);
  } catch {
    return null;
  }
}

/** The full read's value for one row, or null when it has none. */
export function fullValue(full: CardV2FactGroup[], label: string): string | null {
  return full.flatMap((g) => g.rows).find((r) => r.label === label)?.value || null;
}

/** The public page's own words for a fact the full read states under another label. */
const PUBLIC_LABEL: Readonly<Record<string, string>> = { "Flood zone": "Flood" };

/**
 * The public card's facts with the shared full read, each fact once. A full-read value replaces the public row of the
 * same fact; where the full read has no value, a published public one stays (its source line stays with it).
 */
export function withFullRead(publicFacts: CardV2FactGroup[], full: CardV2FactGroup[]): CardV2FactGroup[] {
  const published = new Set(publicFacts.flatMap((g) => g.rows.filter((r) => r.value).map((r) => r.label)));
  const shared = full.map((g) => ({
    group: g.group,
    rows: g.rows.filter((r) => r.value || !published.has(PUBLIC_LABEL[r.label] ?? r.label)),
  }));
  const replaced = new Set(shared.flatMap((g) => g.rows.flatMap((r) => [r.label, PUBLIC_LABEL[r.label] ?? r.label])));
  const extraProperty = shared.find((g) => g.group === "Property")?.rows ?? [];
  const kept = publicFacts.map((g) => ({
    group: g.group,
    rows: g.group === "Property" ? [...g.rows.filter((r) => !replaced.has(r.label)), ...extraProperty] : g.rows.filter((r) => !replaced.has(r.label)),
  }));
  return [...kept, ...shared.filter((g) => g.group !== "Property")].filter((g) => g.rows.length > 0);
}
