/**
 * Fail-closed refusal for routes that consume the loaded zoning layers.
 *
 * When factory `zoning_source` yielded no usable registry (zero approved rows,
 * read error, missing table) the server still boots, but anything that needs
 * the zoning layers must say so. The one thing it must never do is answer as
 * if there were no zoning ("no layer registered for this county"); that is a
 * claim about Texas, and an empty registry is a claim about this process.
 *
 * Refusal shape: HTTP 503, `{ error: "zoning-source-unavailable", reason }`,
 * `Cache-Control: no-store`, logged at error level on every refusal.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  getZoningSourceState,
  isZoningSourceUnavailableError,
  ZONING_SOURCE_UNAVAILABLE_CODE,
} from "@workspace/cad-ingest/zoning-layers";
import { logger } from "./logger";

export function refuseZoningSourceUnavailable(
  req: Request,
  res: Response,
  reason: string,
): void {
  const path = req.originalUrl?.split("?")[0] ?? req.url;
  logger.error(
    { code: ZONING_SOURCE_UNAVAILABLE_CODE, reason, path, method: req.method },
    "zoning_source_unavailable: refusing request",
  );
  res
    .status(503)
    .set("Cache-Control", "no-store")
    .json({ error: ZONING_SOURCE_UNAVAILABLE_CODE, reason });
}

/** Route guard: refuse up front when the zoning source is not loaded. */
export const requireZoningSource: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const state = getZoningSourceState();
  if (state.state === "unavailable") {
    refuseZoningSourceUnavailable(req, res, state.reason);
    return;
  }
  next();
};

/**
 * For handlers that catch broadly: returns true (and has answered 503) when
 * `err` is the registry's "not available" error, so a catch-all 500 or a
 * degraded answer can never stand in for the named refusal.
 */
export function refuseIfZoningSourceUnavailable(
  err: unknown,
  req: Request,
  res: Response,
): boolean {
  if (!isZoningSourceUnavailableError(err)) return false;
  const reason =
    (err as { reason?: unknown }).reason !== undefined
      ? String((err as { reason?: unknown }).reason)
      : err.message;
  refuseZoningSourceUnavailable(req, res, reason);
  return true;
}
