/**
 * Site to house: the Smart Site side of the Naevus plan store's `search_plans`
 * (SITE_TO_HOUSE_CONTRACT_1211.md section 2).
 *
 * The browser asks this API; this API asks the store's PUBLIC developer route
 * (GET /v1/plans/search, smart-files #968) with the CORTEX plan-search app key
 * (NAEVUS_B1_APP_KEY on api-server, set from the CORTEX key item; read scope; no
 * on-behalf-of user, since the query is numbers only). NOT the Smart Site key:
 * smartsite-mcp has its own NAEVUS_B1_APP_KEY (from NAEVUS_B1_APP_KEY_SMARTSITE),
 * and that key never goes on api-server. The key is read from env and never leaves
 * the process. The private /commerce/plans/search route and its
 * SMART_FILES_PLAN_SEARCH_TOKEN are retired here. Nothing
 * here returns the token, an upstream header or an upstream message.
 *
 * Request: only the contract's numbers and filters pass (a whitelist, at every
 * level). Any other key, and in particular anything parcel, address or
 * owner-like, is dropped before the call. The query is numbers only.
 *
 * Answers: success passes through. Every "the store is not there" case (no
 * key configured, 401, 403, 404, 429, 5xx, timeout, network) is NOT_AVAILABLE, never an
 * error. The store's own validation codes pass through as a code with fixed
 * copy.
 */

export const PLAN_STORE_URL = "https://naevus.io/v1/plans/search";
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
/** A range of numbers. `bound` fixes each end (beds: whole 0..12, baths: 0..12). Non-numbers are dropped. */
function range(v: unknown, bound: (n: number) => number = (n) => n): { min?: number; max?: number } | undefined {
  if (!isObj(v)) return undefined;
  const out: { min?: number; max?: number } = {};
  if (fin(v.min)) out.min = bound(v.min);
  if (fin(v.max)) out.max = bound(v.max);
  return Object.keys(out).length ? out : undefined;
}
const wholeTo12 = (n: number) => Math.min(12, Math.max(0, Math.round(n)));
const upTo12 = (n: number) => Math.min(12, Math.max(0, n));

/** The whitelist. Unknown keys never survive, at any depth. */
export function sanitizePlanSearchRequest(body: unknown): SanitizeResult {
  if (!isObj(body) || !isObj(body.fit)) return { ok: false, error: "fit_required" };
  const { maxWidthFt, maxDepthFt, allowMirror } = body.fit;
  if (!fin(maxWidthFt) || !fin(maxDepthFt) || maxWidthFt <= 0 || maxDepthFt <= 0) {
    return { ok: false, error: "fit_invalid" };
  }
  const request: PlanSearchRequest = { fit: { maxWidthFt, maxDepthFt } };
  if (typeof allowMirror === "boolean") request.fit.allowMirror = allowMirror;
  const beds = range(body.beds, wholeTo12);
  if (beds) request.beds = beds;
  const baths = range(body.baths, upTo12);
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
  // The store REFUSES a limit outside 1..24, so it is clamped here, never passed through.
  if (fin(body.limit)) request.limit = Math.min(24, Math.max(1, Math.round(body.limit)));
  if (typeof body.cursor === "string" && body.cursor) request.cursor = body.cursor;
  return { ok: true, request };
}

/**
 * The one plain secret: NAEVUS_B1_APP_KEY (the CORTEX plan-search app key, never Smart Site's),
 * sent as a bearer token. Null when it is not set. No other env name is read: the
 * retired SMART_FILES_PLAN_SEARCH_TOKEN is ignored on purpose.
 */
export function resolvePlanStoreToken(env: Record<string, string | undefined> = process.env): string | null {
  const t = env.NAEVUS_B1_APP_KEY?.trim();
  return t ? t : null;
}

/** The public route takes the same search as flat query params (smart-files #968). */
export function planSearchQuery(r: PlanSearchRequest): URLSearchParams {
  const q = new URLSearchParams();
  q.set("max_width_ft", String(r.fit.maxWidthFt));
  q.set("max_depth_ft", String(r.fit.maxDepthFt));
  if (r.fit.allowMirror !== undefined) q.set("allow_mirror", String(r.fit.allowMirror));
  const pair = (name: string, v?: { min?: number; max?: number }) => {
    if (v?.min !== undefined) q.set(`${name}_min`, String(v.min));
    if (v?.max !== undefined) q.set(`${name}_max`, String(v.max));
  };
  pair("beds", r.beds);
  pair("baths", r.baths);
  pair("heated_sqft", r.heatedSqFt);
  if (r.stories?.length) q.set("stories", r.stories.join(","));
  if (r.sort) q.set("sort", r.sort);
  if (r.limit !== undefined) q.set("limit", String(r.limit));
  if (r.cursor) q.set("cursor", r.cursor);
  return q;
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

function hasPassCode(code: string): boolean {
  return Object.hasOwn(PASS_CODES, code);
}

function codeAnswer(code: string): PlanProxyAnswer {
  return { status: 400, body: { ok: false, error: code, message: PASS_CODES[code] } };
}

export interface ProxyDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Told only a status code or a reason word on failure. Never the token, a header or a body. */
  logFailure?: (what: string) => void;
}

function pickObj(v: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of keys) if (Object.hasOwn(v, k) && v[k] !== undefined) out[k] = v[k];
  return out;
}

const PLAN_KEYS = [
  "footprintWidthFt", "footprintDepthFt", "stories", "beds", "baths", "heatedSqFt",
  "footprintPolygonFt", "garage", "entryFacade", "mirrorable", "revisionsOffered",
] as const;

/** One listing, field by field. Anything the contract does not name is dropped. */
function pickListing(p: unknown): Record<string, unknown> | null {
  if (!isObj(p) || typeof p.offerId !== "string" || typeof p.title !== "string") return null;
  const plan = pickObj(p.plan, PLAN_KEYS);
  const fit = pickObj(p.fit, ["spareWidthFt", "spareDepthFt", "method"]);
  if (!plan || !fit) return null;
  const garage = pickObj(plan.garage, ["bays", "side", "entry"]);
  if (garage) plan.garage = garage;
  else delete plan.garage;
  return {
    offerId: p.offerId,
    title: p.title,
    designer: pickObj(p.designer, ["id", "name"]) ?? { id: "", name: null },
    plan,
    fit,
    terms: isObj(p.terms) ? p.terms : {},
    previewUrl: typeof p.previewUrl === "string" ? p.previewUrl : null,
    link: typeof p.link === "string" ? p.link : "",
  };
}

/** The success body, whitelisted. The store's other fields never pass. */
export function pickSearchSuccess(upstream: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(upstream.plans)) return null;
  const plans = upstream.plans.map(pickListing).filter((p): p is Record<string, unknown> => p !== null);
  return {
    ok: true,
    totalFit: fin(upstream.totalFit) ? upstream.totalFit : plans.length,
    totalPlansInStore: fin(upstream.totalPlansInStore) ? upstream.totalPlansInStore : plans.length,
    plans,
    nextCursor: typeof upstream.nextCursor === "string" ? upstream.nextCursor : null,
  };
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
    const res = await f(`${PLAN_STORE_URL}?${planSearchQuery(clean.request).toString()}`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      signal: ctl.signal,
      // The store is never expected to redirect; following one would carry the bearer elsewhere.
      redirect: "error",
    });
    // Our key is not accepted (invalid_key, scope_missing, revoked), the route is missing,
    // we are rate limited, or the store is down: not available, not an error.
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 405 || res.status === 429 || res.status >= 500) {
      deps.logFailure?.(`store status ${res.status}`);
      return NOT_AVAILABLE;
    }
    const upstream: unknown = await res.json().catch(() => null);
    if (!isObj(upstream)) {
      deps.logFailure?.("store body unreadable");
      return NOT_AVAILABLE;
    }
    if (upstream.ok === false || !res.ok) {
      const code = typeof upstream.error === "string" ? upstream.error : "";
      if (code === "unauthorized" || code === "search_unconfigured" || code === "invalid_key" || code === "scope_missing" || code === "revoked") {
        deps.logFailure?.(`store ${code}`);
        return NOT_AVAILABLE;
      }
      if (hasPassCode(code)) return codeAnswer(code);
      deps.logFailure?.(`store status ${res.status}`);
      return NOT_AVAILABLE;
    }
    const success = pickSearchSuccess(upstream);
    if (!success) {
      deps.logFailure?.("store body not a search answer");
      return NOT_AVAILABLE;
    }
    return { status: 200, body: success };
  } catch (err) {
    // The reason word only: an abort is a timeout, a redirect or network fault is a fetch failure. Never the message.
    deps.logFailure?.((err as { name?: string } | null)?.name === "AbortError" ? "timeout" : "fetch failed");
    return NOT_AVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}
