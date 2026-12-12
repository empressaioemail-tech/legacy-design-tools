import type { Request, Response, NextFunction } from "express";

/**
 * POST /api/brokerage/v1/brief runs an LLM brief with no credit charge. The
 * Chrome extension's free-brief cap that used to bound it is deleted, and no
 * brief price is ruled, so a signed-in Smart Site user session must not reach
 * it: any free sign-up would get unlimited briefs. Service-token callers (the
 * MCP server, which meters the brief itself) and operator API keys still pass.
 */
export function refuseUserTierBrief(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (req.brokerageServiceCaller !== true && req.brokerageAuth?.tier === "user") {
    res.status(403).json({
      error: "brief_not_available_to_user_sessions",
      message:
        "Property briefs are not available to signed-in user sessions. Use Smart Site in Claude, ChatGPT or Grok.",
    });
    return;
  }
  next();
}
