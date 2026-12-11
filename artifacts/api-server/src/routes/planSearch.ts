/**
 * Site to house: POST /property-explorer/v1/plans/search
 *
 * The browser's door to the Naevus plan store's `search_plans`. Needs a signed-in
 * Property Explorer user. All the work, and the service token, are in
 * lib/planStoreProxy.ts.
 */
import { Router, type Request, type Response } from "express";
import { requirePeAuthenticated } from "../lib/peEntitlement";
import { searchPlansViaStore } from "../lib/planStoreProxy";

const router = Router();

router.post("/property-explorer/v1/plans/search", requirePeAuthenticated, async (req: Request, res: Response) => {
  const answer = await searchPlansViaStore(req.body);
  res.status(answer.status).json(answer.body);
});

export default router;
