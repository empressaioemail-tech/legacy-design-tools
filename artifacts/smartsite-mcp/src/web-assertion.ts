/**
 * The Smart Site web app's server calling /mcp for a signed-in web user (hauska-map's property card proxy). The web app
 * holds no AuthKit token, so its server signs a short-lived HS256 assertion per request. It travels in its own header, so
 * the AuthKit bearer path is not touched. Off unless SMARTSITE_WEB_ASSERTION_SECRET is set (32 bytes or more).
 * Claim set and allowed calls: README, "Web app assertion".
 */

import { jwtVerify } from "jose";

import { PROPERTY_CARD_V2_URI } from "./property-card-v2/resource.js";

export const WEB_ASSERTION_HEADER = "x-smartsite-web-assertion";
export const WEB_ASSERTION_ISSUER = "smartsite-web";
export const WEB_ASSERTION_AUDIENCE = "smartsite-mcp";
export const WEB_ASSERTION_PURPOSE = "web-card";
export const WEB_ASSERTION_MAX_LIFETIME_S = 300;
export const WEB_ASSERTION_CLOCK_SKEW_S = 30;
export const WEB_ASSERTION_REPLAY_MAX = 50_000;

/** The tools the property card calls (card-v2), spelled out so a new card tool is a choice made here too. */
export const WEB_ASSERTION_TOOLS: readonly string[] = [
  "open_property",
  "property_details",
  "run_study",
  "study_status",
  "get_report",
  "flood_map",
  "site_model",
  "terrain_file",
  "licensed_item",
  "climate_facts",
  "keep_plan",
  // The card's "Place a house" on the web, where no AI is there to call it.
  "place_my_plan",
];

/** The signing secret, or null when the path is off. */
export function webAssertionSecret(): Uint8Array | null {
  const bytes = new TextEncoder().encode(process.env.SMARTSITE_WEB_ASSERTION_SECRET?.trim() ?? "");
  return bytes.length >= 32 ? bytes : null;
}

/** jti -> the second after which the assertion can no longer verify. Per instance. */
const used = new Map<string, number>();

/** False when this jti was already used, or the cache is full of live ones (refuse rather than forget one). */
export function consumeJti(jti: string, until: number, now: number, max = WEB_ASSERTION_REPLAY_MAX): boolean {
  const seen = used.get(jti);
  if (seen !== undefined && seen >= now) return false;
  if (used.size >= max) {
    for (const [key, end] of used) if (end < now) used.delete(key);
    if (used.size >= max) return false;
  }
  used.set(jti, until);
  return true;
}

/** Test hook. */
export function resetWebAssertionReplayForTests(): void {
  used.clear();
}

const shortText = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;

/** The user id a good, unused assertion names; null for anything else. Uses up the jti. */
export async function verifyWebAssertion(token: string, secret: Uint8Array): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      issuer: WEB_ASSERTION_ISSUER,
      audience: WEB_ASSERTION_AUDIENCE,
      clockTolerance: WEB_ASSERTION_CLOCK_SKEW_S,
      requiredClaims: ["sub", "iat", "exp", "jti", "purpose"],
      currentDate: new Date(now * 1000),
    });
    const { sub, jti, iat, exp, aud, purpose } = payload;
    if (aud !== WEB_ASSERTION_AUDIENCE || purpose !== WEB_ASSERTION_PURPOSE) return null;
    if (!shortText(sub) || sub.startsWith("anon_") || !shortText(jti)) return null;
    if (typeof iat !== "number" || typeof exp !== "number") return null;
    if (exp - iat > WEB_ASSERTION_MAX_LIFETIME_S || iat > now + WEB_ASSERTION_CLOCK_SKEW_S) return null;
    return consumeJti(jti, exp + WEB_ASSERTION_CLOCK_SKEW_S, now) ? sub : null;
  } catch {
    return null;
  }
}

function allowedMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const { method, params } = message as { method?: unknown; params?: { name?: unknown; uri?: unknown } };
  if (method === "initialize" || method === "notifications/initialized" || method === "tools/list") return true;
  if (method === "resources/read") return params?.uri === PROPERTY_CARD_V2_URI;
  if (method === "tools/call") return typeof params?.name === "string" && WEB_ASSERTION_TOOLS.includes(params.name);
  return false;
}

/** The whole body (one message or a batch) is inside what the web card may do. */
export function webAssertionAllows(body: unknown): boolean {
  if (Array.isArray(body)) return body.length > 0 && body.every(allowedMessage);
  return allowedMessage(body);
}
