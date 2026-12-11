/**
 * Site to house: the Smart Site side of the Naevus plan store's `search_plans`
 * (SITE_TO_HOUSE_CONTRACT_1211.md section 2).
 *
 * The browser asks this API; this API asks the store, server to server, with a
 * service token that is read from env and never leaves the process. Nothing
 * here returns the token, an upstream header or an upstream message.
 *
 * Request: only the contract's numbers and filters pass (a whitelist, at every
 * level). Any other key, and in particular anything parcel, address or
 * owner-like, is dropped before the call. The query is numbers only.
 *
 * Answers: success passes through. Every "the store is not there" case (no
 * token configured, 401, 404, 5xx, timeout, network) is NOT_AVAILABLE, never an
 * error. The store's own validation codes pass through as a code with fixed
 * copy.
 */

export const PLAN_STORE_URL = "https://naevus.io/api/smart-files/commerce/plans/search";
export const PLAN_STORE_TIMEOUT_MS = 4000;

export const SORTS = ["best_fit", "heated_desc", "heated_asc", "beds_desc", "newest"] as const;
export const STORY_VALUES = [1, 1.5, 2, 3] as const;

export interface PlanSearchRequest {
  fit: { maxWidthFt: number; maxDepthFt: number; allowMirror?: boolean };
  beds?: { min?: number; max?: number };
  baths?: { min?: number; max?: number };
  stories?: number[];
  heatedSqFt?: { min?: number; max?: number };
  sort?: (typeof SORTS)[number];
  limit?: number;
  cursor?: string | null;
}

export type SanitizeResult = { ok: true; request: PlanSearchRequest } | { ok: false; error: "fit_required" | "fit_invalid" };

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function fin(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function range(v: unknown): { min?: number; max?: number } | undefined {
  if (!isObj(v)) return undefined;
  const out: { min?: number; max?: number } = {};
  if (fin(v.min)) out.min = v.min;
  if (fin(v.max)) out.max = v.max;
  return Object.keys(out).length ? out : undefined;
}

/** The whitelist. Unknown keys never survive, at any depth. */
export function sanitizePlanSearchRequest(body: unknown): SanitizeResult {
  if (!isObj(body) || !isObj(body.fit)) return { ok: false, error: "fit_required" };
  const { maxWidthFt, maxDepthFt, allowMirror } = body.fit;
  if (!fin(maxWidthFt) || !fin(maxDepthFt) || maxWidthFt <= 0 || maxDepthFt <= 0) {
    return { ok: false, error: "fit_invalid" };
  }
  const request: PlanSearchRequest = { fit: { maxWidthFt, maxDepthFt } };
  if (typeof allowMirror === "boolean") request.fit.allowMirror = allowMirror;
  const beds = range(body.beds);
  if (beds) request.beds = beds;
  const baths = range(body.baths);
  if (baths) request.baths = baths;
  const heated = range(body.heatedSqFt);
  if (heated) request.heatedSqFt = heated;
  if (Array.isArray(body.stories)) {
    const ok = [...new Set(body.stories.filter((s): s is number => (STORY_VALUES as readonly number[]).includes(s as number)))];
    if (ok.length) request.stories = ok;
  }
  if (typeof body.sort === "string" && (SORTS as readonly string[]).includes(body.sort)) {
    request.sort = body.sort as PlanSearchRequest["sort"];
  }
  if (fin(body.limit)) request.limit = Math.min(24, Math.max(1, Math.round(body.limit)));
  if (typeof body.cursor === "string" && body.cursor) request.cursor = body.cursor;
  return { ok: true, request };
}

/**
 * The service token. SMART_FILES_SERVICE_TOKEN, else the entry named by
 * SMART_FILES_PLAN_TOKEN_NAME (default "smartsite") in SMART_FILES_SERVICE_TOKENS
 * when that is a JSON array of { name, token }. Null when none is configured.
 */
export function resolvePlanStoreToken(env: Record<string, string | undefined> = process.env): string | null {
  const direct = env.SMART_FILES_SERVICE_TOKEN?.trim();
  if (direct) return direct;
  const raw = env.SMART_FILES_SERVICE_TOKENS;
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const name = env.SMART_FILES_PLAN_TOKEN_NAME?.trim() || "smartsite";
    const hit = parsed.find((e) => isObj(e) && e.name === name && typeof e.token === "string" && e.token);
    return hit ? String((hit as { token: string }).token) : null;
  } catch {
    return null;
  }
}

/** Store validation codes that pass through to the caller, with fixed copy. */
const PASS_CODES: Record<string, string> = {
  numbers_only: "The plan search takes numbers only.",
  unknown_field: "The plan search had a field the store does not accept.",
  fit_required: "The plan search needs a fit.",
  fit_invalid: "That fit is not one the store can search.",
  stories_invalid: "Stories must be 1, 1.5, 2 or 3.",
  sort_invalid: "That sort is not available.",
  limit_invalid: "The limit must be 1 to 24.",
  cursor_invalid: "That page cursor does not belong to this search.",
};

export type PlanProxyAnswer =
  | { status: number; body: Record<string, unknown> };

export const NOT_AVAILABLE: PlanProxyAnswer = {
  status: 503,
  body: { ok: false, error: "not_available", message: "House plans aren't available yet." },
};

function codeAnswer(code: string): PlanProxyAnswer {
  return { status: 400, body: { ok: false, error: code, message: PASS_CODES[code] } };
}

export interface ProxyDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** One search. Never throws; never carries the token, upstream headers or upstream messages out. */
export async function searchPlansViaStore(body: unknown, deps: ProxyDeps = {}): Promise<PlanProxyAnswer> {
  const clean = sanitizePlanSearchRequest(body);
  if (!clean.ok) return codeAnswer(clean.error);
  const token = resolvePlanStoreToken(deps.env ?? process.env);
  if (!token) return NOT_AVAILABLE;
  const f = deps.fetchImpl ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), deps.timeoutMs ?? PLAN_STORE_TIMEOUT_MS);
  try {
    const res = await f(PLAN_STORE_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(clean.request),
      signal: ctl.signal,
    });
    // Our token is not accepted, the route is missing, or the store is down: not available, not an error.
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 405 || res.status >= 500) {
      return NOT_AVAILABLE;
    }
    const upstream: unknown = await res.json().catch(() => null);
    if (!isObj(upstream)) return NOT_AVAILABLE;
    if (upstream.ok === false || !res.ok) {
      const code = typeof upstream.error === "string" ? upstream.error : "";
      if (code === "unauthorized") return NOT_AVAILABLE;
      return PASS_CODES[code] ? codeAnswer(code) : NOT_AVAILABLE;
    }
    if (!Array.isArray(upstream.plans)) return NOT_AVAILABLE;
    return { status: 200, body: { ok: true, ...upstream } };
  } catch {
    return NOT_AVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}
