/**
 * Which studies of a parcel an account has paid for now. Shared by the property card (what it may draw) and by the
 * sitecontext export (whether the flood study's water may be handed out), so both answer from one rule.
 */
import { REPORT_KIND_ACTION } from "@workspace/db/smartsite-credits";

import { cortexFetch, loadCortexClientConfig } from "../cortex-client.js";
import type { CardV2StudyKind } from "../property-card-v2-contract.js";
import { rec, STUDY_KINDS } from "./shape.js";

type Json = Record<string, unknown>;
const PAID_WINDOW_MS = 30 * 86_400_000;
export const READ_TIMEOUT_MS = 8_000;

export async function readRoute(path: string, userId: string): Promise<Json | null> {
  const config = loadCortexClientConfig();
  if (!config) return null;
  try {
    const res = await cortexFetch(config, `/api/property-explorer/v1/${path}`, { userId, timeoutMs: READ_TIMEOUT_MS });
    return res.ok ? rec(await res.json()) : null;
  } catch {
    return null;
  }
}

/**
 * Which studies of this parcel are paid for now, from the ledger's own list (spends and reversals, newest 200).
 * Null when it cannot be read. An operator account is never charged, so everything counts as paid.
 * The list carries no run reference, so a with-building run counts as that kind paid.
 */
export async function paidStudies(userId: string, devRole: boolean, parcelId: string): Promise<Set<CardV2StudyKind> | null> {
  if (devRole) return new Set(STUDY_KINDS);
  const body = await readRoute("credits/activity", userId);
  if (!body || !Array.isArray(body.entries)) return null;
  const net = new Map<string, number>();
  for (const raw of body.entries) {
    const e = rec(raw);
    if (e.parcelNodeId !== parcelId || typeof e.action !== "string" || typeof e.credits !== "number") continue;
    const at = Date.parse(String(e.at));
    if (!Number.isFinite(at) || Date.now() - at > PAID_WINDOW_MS) continue;
    net.set(e.action, (net.get(e.action) ?? 0) + e.credits);
  }
  return new Set(STUDY_KINDS.filter((k) => (net.get(REPORT_KIND_ACTION[k]!) ?? 0) < 0));
}
