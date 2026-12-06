/**
 * Smart Site report push notifications (Dec 6 build): the run routes.
 *
 *   POST /property-explorer/v1/report-runs              the BFF registers a run after the engine accepts the job
 *   POST /property-explorer/v1/report-runs/:runId/seen  the app showed the result: no push for it
 *   POST /property-explorer/v1/report-runs/seen         same, by {kind, parcelNodeId} (the app needs no run id)
 *
 * Both are the signed-in person's own: a run is registered under, and can only
 * be marked seen by, the session's user. The sweep (`lib/smartsiteReportRunsSweep.ts`)
 * does the rest.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { SMARTSITE_REPORT_KINDS } from "@workspace/db";
import { requirePeAuthenticated, resolvePeOwnerUserId } from "../lib/peEntitlement";
import { markReportRunSeen, markReportRunsSeenFor, registerReportRun } from "../lib/smartsiteReportRuns";
import { isValidParcelNodeId } from "./brokerageNodeFacets";

const router = Router();

const RegisterBody = z
  .object({
    kind: z.enum(SMARTSITE_REPORT_KINDS),
    parcelNodeId: z.string().min(1).max(128),
    jobRef: z.string().max(200).optional(),
    address: z.string().max(300).nullish(),
    /** The run id the BFF charged this report under; omitted when nothing was charged. */
    creditRunId: z.string().min(1).max(160).nullish(),
  })
  .strict();

router.post(
  "/property-explorer/v1/report-runs",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = RegisterBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const b = parsed.data;
    if (!isValidParcelNodeId(b.parcelNodeId)) {
      res.status(400).json({ error: "invalid_parcel_node_id" });
      return;
    }
    const out = await registerReportRun({
      owner: userId,
      kind: b.kind,
      parcelNodeId: b.parcelNodeId,
      jobRef: b.jobRef,
      address: b.address ?? null,
      creditRunId: b.creditRunId ?? null,
    });
    if (!out.ok) {
      res.status(429).json({ error: out.error });
      return;
    }
    res.status(out.created ? 201 : 200).json({ runId: out.runId, state: out.state });
  },
);

const SeenByReportBody = z
  .object({ kind: z.enum(SMARTSITE_REPORT_KINDS), parcelNodeId: z.string().min(1).max(128) })
  .strict();

router.post(
  "/property-explorer/v1/report-runs/seen",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const parsed = SeenByReportBody.safeParse(req.body ?? {});
    if (!parsed.success || !isValidParcelNodeId(parsed.data.parcelNodeId)) {
      res.status(400).json({ error: "invalid_input" });
      return;
    }
    const updated = await markReportRunsSeenFor(userId, parsed.data.kind, parsed.data.parcelNodeId);
    res.json({ ok: true, updated });
  },
);

router.post(
  "/property-explorer/v1/report-runs/:runId/seen",
  requirePeAuthenticated,
  async (req: Request, res: Response) => {
    const userId = resolvePeOwnerUserId(req)!;
    const runId = String(req.params["runId"] ?? "");
    if (!z.string().uuid().safeParse(runId).success) {
      res.status(400).json({ error: "invalid_run_id" });
      return;
    }
    // Someone else's run, or none: the same 404, so ids cannot be probed.
    if (!(await markReportRunSeen(userId, runId))) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ ok: true });
  },
);

export default router;
