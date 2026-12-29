/**
 * WorkOS AuthKit bearer validation + fail-closed gate (P-87 items 10/11).
 * Bearer-without-OAuth is 401; no silent public catalog.
 * The one other way in is the web app server's signed assertion (web-assertion.ts).
 */

import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

import { recordMcpClientDetached } from "./connection-record.js";
import { ingestHostSessionFromBody, isOpenAiRequest } from "./host-ui-capability.js";
import { noteMcpClientFromInitializeBody } from "./mcp-client-context.js";
import { resolveSmartsiteUserFromClaims, type IdentityClaims } from "./identity.js";
import { wwwAuthenticateHeader } from "./oauth-metadata.js";
import { runWithAuth, type SmartsiteAuthContext } from "./request-context.js";
import {
  verifyWebAssertion,
  WEB_ASSERTION_HEADER,
  webAssertionAllows,
  webAssertionSecret,
} from "./web-assertion.js";
import type { PeOidcProvider } from "@workspace/db/schema";

export type AuthConfig = {
  workosClientId: string | null;
  workosIssuer: string | null;
  jwksUri: string | null;
  devMode: boolean;
};

export function loadAuthConfig(): AuthConfig {
  return {
    workosClientId: process.env.WORKOS_CLIENT_ID?.trim() || null,
    workosIssuer: process.env.WORKOS_ISSUER?.trim() || null,
    jwksUri: process.env.WORKOS_JWKS_URI?.trim() || null,
    devMode: process.env.SMARTSITE_MCP_DEV_MODE === "true",
  };
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

function claimsFromDevToken(token: string): IdentityClaims | null {
  // Local-only: SMARTSITE_MCP_DEV_TOKEN=google:sub123:user@example.com
  const expected = process.env.SMARTSITE_MCP_DEV_TOKEN;
  if (!expected || token !== expected) return null;
  const [provider, subject, email] = expected.split(":");
  if (provider !== "google" && provider !== "microsoft") return null;
  if (!subject) return null;
  return { provider: provider as PeOidcProvider, subject, email };
}

function claimsFromJwt(payload: JWTPayload): IdentityClaims | null {
  const sub = typeof payload.sub === "string" ? payload.sub : null;
  if (!sub) return null;

  const email =
    typeof payload.email === "string"
      ? payload.email
      : typeof payload["https://workos.com/claims/email"] === "string"
        ? (payload["https://workos.com/claims/email"] as string)
        : null;

  const providerClaim =
    typeof payload.provider === "string"
      ? payload.provider
      : typeof payload["https://workos.com/claims/provider"] === "string"
        ? (payload["https://workos.com/claims/provider"] as string)
        : null;

  const provider: PeOidcProvider | undefined =
    providerClaim === "google" || providerClaim === "GoogleOAuth"
      ? "google"
      : providerClaim === "microsoft" || providerClaim === "MicrosoftOAuth"
        ? "microsoft"
        : undefined;

  return { provider, subject: sub, email };
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getJwks(jwksUri: string) {
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUri));
  }
  return jwks;
}

async function verifyWorkosBearer(
  token: string,
  config: AuthConfig,
): Promise<IdentityClaims | null> {
  if (!config.jwksUri) return null;
  const audience =
    process.env.SMARTSITE_MCP_RESOURCE?.trim() ||
    "https://mcp.smartsite.cloud/mcp";
  try {
    const { payload } = await jwtVerify(token, getJwks(config.jwksUri), {
      audience,
      issuer: config.workosIssuer ?? undefined,
    });
    return claimsFromJwt(payload);
  } catch {
    return null;
  }
}

function unauthorized(res: Response, reason: string): void {
  res
    .status(401)
    .set("WWW-Authenticate", wwwAuthenticateHeader())
    .json({
      error: "unauthorized",
      reason,
      message: "Smart Site MCP requires OAuth. Unresolvable credentials are refused.",
    });
}

/**
 * The web app's card proxy. The same user lookup as AuthKit (by users.id), so the same credits, limits and saved
 * properties. It is not an AI connection: nothing is recorded and no host session is remembered.
 */
async function webAssertionAuth(
  req: Request,
  res: Response,
  next: NextFunction,
  token: string,
  secret: Uint8Array,
): Promise<void> {
  // Two credentials name two possible users; refuse rather than pick one.
  const userId = req.headers.authorization ? null : await verifyWebAssertion(token, secret);
  if (!userId) {
    unauthorized(res, "invalid_web_assertion");
    return;
  }
  const resolved = await resolveSmartsiteUserFromClaims({ subject: userId });
  if (!resolved.ok) {
    unauthorized(res, resolved.reason);
    return;
  }
  if (!webAssertionAllows(req.body)) {
    const id = (req.body as { id?: unknown } | undefined)?.id;
    res.status(403).json({
      jsonrpc: "2.0",
      id: typeof id === "string" || typeof id === "number" ? id : null,
      error: {
        code: -32601,
        message: "Not allowed for a web app assertion: only the property card's own tools and resource.",
      },
    });
    return;
  }
  const ctx: SmartsiteAuthContext = {
    userId: resolved.userId,
    email: null,
    accountEmail: resolved.email,
    devRole: resolved.entitlement.devRole,
    hostSession: { clientName: "smartsite-web", uiCapable: true },
    openAiRequest: false,
    authVia: "web-assertion",
  };
  runWithAuth(ctx, () => next());
}

export function buildMcpAuthMiddleware(config: AuthConfig = loadAuthConfig()) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // With no secret the header is not read at all.
    const assertion = req.headers[WEB_ASSERTION_HEADER];
    const secret = assertion === undefined ? null : webAssertionSecret();
    if (secret) {
      await webAssertionAuth(req, res, next, String(assertion), secret);
      return;
    }

    const token = bearerToken(req);
    if (!token) {
      unauthorized(res, "missing_bearer");
      return;
    }

    let claims: IdentityClaims | null = null;

    if (config.devMode) {
      claims = claimsFromDevToken(token);
    } else {
      claims = await verifyWorkosBearer(token, config);
    }

    if (!claims) {
      unauthorized(res, "invalid_oauth_token");
      return;
    }

    const resolved = await resolveSmartsiteUserFromClaims(claims);
    if (!resolved.ok) {
      unauthorized(res, resolved.reason);
      return;
    }

    const hostSession = ingestHostSessionFromBody(resolved.userId, req.body);

    const ctx: SmartsiteAuthContext = {
      userId: resolved.userId,
      email: claims.email ?? null,
      accountEmail: resolved.email,
      devRole: resolved.entitlement.devRole,
      hostSession,
      openAiRequest: isOpenAiRequest(req.headers["user-agent"], req.body),
    };

    // P-87 Claude Sync — the connected signal. Only an `initialize` that
    // NAMES its client writes anything, and a failed write never reaches this
    // response. `express.json` is mounted ahead of this middleware in app.ts,
    // so `req.body` is parsed here.
    recordMcpClientDetached(ctx.userId, req.body);
    noteMcpClientFromInitializeBody(ctx.userId, req.body);

    runWithAuth(ctx, () => next());
  };
}

/** Reject initialize when auth is not configured (production fail-closed). */
export function isAuthConfigured(config: AuthConfig = loadAuthConfig()): boolean {
  if (config.devMode) return true;
  return Boolean(config.jwksUri && config.workosIssuer);
}
